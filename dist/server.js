// src/server/index.ts
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

// src/shared/consts.ts
var TICK_RATE = 30;
var DT = 1 / TICK_RATE;
var WORLD = 9e3;
var CELL = 256;
var COLS = Math.ceil(WORLD / CELL);
var BASE_W = 640;
var MAX_LEVEL = 100;
var VIEW_W = 1920;
var VIEW_H = 1080;
var VIEW_MARGIN = 150;
var NAME_MAX = 15;
var T = { Tank: 0, Bullet: 1, Square: 2, Triangle: 3, Pentagon: 4, Alpha: 5, Crasher: 6, Turret: 7, Drone: 8, Trap: 9, Missile: 10 };
var SHAPES = {
  2: { hp: 10, r: 24, xp: 10, dmg: 0.2, res: 1, target: 150 },
  3: { hp: 30, r: 26, xp: 25, dmg: 0.45, res: 1.5, target: 45 },
  4: { hp: 100, r: 44, xp: 130, dmg: 0.6, res: 2.5, target: 12 },
  5: { hp: 2500, r: 135, xp: 3e3, dmg: 1.5, res: 6, target: 0 },
  6: { hp: 12, r: 16, xp: 15, dmg: 0.9, res: 1, target: 16 }
};

// src/shared/proto.ts
var MSG_UPDATE = 1;
var MSG_INPUT = 1;
var EV_DAMAGE = 1;
var EV_EXPLOSION = 2;
var EV_SPARK = 3;
var TAU = Math.PI * 2;
var Writer = class {
  buf;
  dv;
  p = 0;
  constructor(size = 1 << 17) {
    this.buf = new Uint8Array(size);
    this.dv = new DataView(this.buf.buffer);
  }
  reset() {
    this.p = 0;
  }
  u8(v) {
    this.dv.setUint8(this.p++, v);
  }
  i8(v) {
    this.dv.setInt8(this.p++, v);
  }
  u16(v) {
    this.dv.setUint16(this.p, v);
    this.p += 2;
  }
  u32(v) {
    this.dv.setUint32(this.p, v >>> 0);
    this.p += 4;
  }
  f32(v) {
    this.dv.setFloat32(this.p, v);
    this.p += 4;
  }
  raw(b2) {
    this.buf.set(b2, this.p);
    this.p += b2.length;
  }
  /** Copie des octets écrits (le tampon interne est réutilisé). */
  take() {
    return this.buf.slice(0, this.p);
  }
};
var Reader = class {
  dv;
  p = 0;
  constructor(buf) {
    this.dv = buf instanceof Uint8Array ? new DataView(buf.buffer, buf.byteOffset, buf.byteLength) : new DataView(buf);
  }
  get left() {
    return this.dv.byteLength - this.p;
  }
  u8() {
    return this.dv.getUint8(this.p++);
  }
  i8() {
    return this.dv.getInt8(this.p++);
  }
  u16() {
    const v = this.dv.getUint16(this.p);
    this.p += 2;
    return v;
  }
  u32() {
    const v = this.dv.getUint32(this.p);
    this.p += 4;
    return v;
  }
  f32() {
    const v = this.dv.getFloat32(this.p);
    this.p += 4;
    return v;
  }
};
var encAngle = (a) => (a % TAU + TAU) % TAU * (65535 / TAU) | 0;
var decAngle = (v) => v * (TAU / 65535);
var clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
var encPos = (v) => clamp(Math.round(v * 4), 0, 65535);
function decodeInput(buf) {
  if (buf.byteLength !== 9 || buf[0] !== MSG_INPUT) return null;
  const r = new Reader(buf);
  r.u8();
  const seq = r.u16(), keys = r.u8() & 15, angle = decAngle(r.u16()), dist = r.u16(), f = r.u8();
  return { seq, keys, angle, dist: Math.min(dist, 2500), fire: (f & 1) !== 0, rmb: (f & 2) !== 0 };
}
function writeMe(w, m) {
  w.f32(m.x);
  w.f32(m.y);
  w.f32(m.vx);
  w.f32(m.vy);
  w.u16(m.ack & 65535);
  w.u16(m.hp);
  w.u16(m.mh);
  w.u32(m.xp);
  w.u8(m.lv);
  w.u8(m.pt);
  for (let i = 0; i < 8; i++) w.u8(m.st[i]);
  w.u8(m.c);
  w.i8(m.c2);
  w.u8(m.dr);
  let mask = 0;
  for (const s of m.sp) mask |= 1 << s;
  w.u8(mask);
  w.u8(m.fl);
}
function writeEntHead(w, type, id, x, y, a) {
  w.u8(type);
  w.u32(id);
  w.u16(encPos(x));
  w.u16(encPos(y));
  w.u16(encAngle(a));
}
function writeTank(w, e, withTurrets) {
  writeEntHead(w, T.Tank, e.id, e.x, e.y, e.angle);
  w.u8(clamp(Math.round(e.r * 2), 0, 255));
  w.u8(clamp(Math.round(e.hp / e.maxHp * 100), 0, 100));
  w.u8(e.cls);
  w.i8(e.cls2);
  w.u8(e.level);
  w.u8(e.team);
  w.u8((e.shield > 0 ? 1 : 0) | (e.stealth ? 2 : 0) | (e.away ? 4 : 0));
  const n = withTurrets ? Math.min(e.ta.length, 16) : 0;
  w.u8(n);
  for (let i = 0; i < n; i++) w.u8(encAngle(e.ta[i]) >> 8);
  w.u8(encAngle(e.spinA) >> 8);
}
function writeShape(w, type, id, x, y, a, hpPct) {
  writeEntHead(w, type, id, x, y, a);
  w.u8(hpPct);
}
function writeBullet(w, type, id, x, y, a, r, owner, team) {
  writeEntHead(w, type, id, x, y, a);
  w.u8(clamp(Math.round(r * 3), 0, 255));
  w.u32(owner);
  w.u8(team);
}
function writeDrone(w, id, x, y, a, r, hpPct, owner, kind, team) {
  writeEntHead(w, T.Drone, id, x, y, a);
  w.u8(clamp(Math.round(r * 3), 0, 255));
  w.u8(hpPct);
  w.u32(owner);
  w.u8(kind);
  w.u8(team);
}
function writeTurret(w, id, x, y, a, r, team) {
  writeEntHead(w, T.Turret, id, x, y, a);
  w.u8(Math.round(r));
  w.u8(team);
}
function writeEvent(w, ev) {
  w.u8(ev[0]);
  w.u16(clamp(Math.round(ev[1]), 0, 65535));
  w.u16(clamp(Math.round(ev[2]), 0, 65535));
  if (ev[0] === EV_DAMAGE) {
    w.u16(clamp(ev[3], 0, 65535));
    w.u8(ev[4]);
  } else if (ev[0] === EV_EXPLOSION) {
    w.u8(ev[3]);
    w.u8(clamp(ev[4], 0, 255));
    w.u8(ev[5]);
  }
}

// src/server/db.ts
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
var SCHEMA_VERSION = 2;
var Database = class {
  constructor(path) {
    this.path = path;
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON;");
    let jm = "delete";
    try {
      jm = String(this.db.prepare("PRAGMA journal_mode = WAL").get().journal_mode).toLowerCase();
    } catch {
    }
    this.journalMode = jm;
    this.db.exec("PRAGMA synchronous = NORMAL");
    this.migrate();
    this.stUpsert = this.db.prepare(`
      INSERT INTO players (name, token, created_at, last_seen, games, kills, total_score, total_time, best_score, best_level, best_class, best_at)
      VALUES (:name, :token, :at, :at, 1, :kills, :score, :dur, :score, :level, :cls, :at)
      ON CONFLICT(name) DO UPDATE SET
        token = CASE WHEN token = '' THEN excluded.token ELSE token END,
        last_seen = excluded.last_seen, games = games + 1, kills = kills + excluded.kills,
        total_score = total_score + excluded.total_score, total_time = total_time + excluded.total_time,
        best_level = CASE WHEN excluded.best_score > best_score THEN excluded.best_level ELSE best_level END,
        best_class = CASE WHEN excluded.best_score > best_score THEN excluded.best_class ELSE best_class END,
        best_at    = CASE WHEN excluded.best_score > best_score THEN excluded.best_at    ELSE best_at    END,
        best_score = MAX(best_score, excluded.best_score)`);
    this.stFind = this.db.prepare("SELECT id FROM players WHERE name = ?");
    this.stInsert = this.db.prepare(`
      INSERT INTO scores (player_id, name, score, level, class_id, class2_id, class_name, duration, kills, mode, end_reason, killed_by, created_at)
      VALUES (:pid, :name, :score, :level, :cid, :cid2, :cname, :dur, :kills, :mode, :reason, :by, :at)`);
    this.stTop = this.db.prepare(`SELECT name, best_score AS score, best_level AS level, best_class AS class, best_at AS at, games
      FROM players WHERE best_score > 0 ORDER BY best_score DESC, best_at ASC LIMIT ?`);
    this.stStats = this.db.prepare(`SELECT name, games, kills, total_score, total_time, best_score, best_level, best_class, best_at, created_at, last_seen
      FROM players WHERE name = ?`);
    this.stOwners = this.db.prepare("SELECT name, token FROM players WHERE token != ''");
  }
  db;
  journalMode;
  stUpsert;
  stFind;
  stInsert;
  stTop;
  stStats;
  stOwners;
  migrate() {
    const v = Number(this.db.prepare("PRAGMA user_version").get().user_version);
    if (v >= SCHEMA_VERSION) return;
    this.db.exec("BEGIN");
    try {
      this.db.exec(`CREATE TABLE IF NOT EXISTS players (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, games INTEGER NOT NULL DEFAULT 0, kills INTEGER NOT NULL DEFAULT 0,
        total_score INTEGER NOT NULL DEFAULT 0, total_time INTEGER NOT NULL DEFAULT 0, best_score INTEGER NOT NULL DEFAULT 0,
        best_level INTEGER NOT NULL DEFAULT 1, best_class TEXT NOT NULL DEFAULT '', best_at INTEGER NOT NULL DEFAULT 0)`);
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_players_best ON players(best_score DESC)");
      this.db.exec(`CREATE TABLE IF NOT EXISTS scores (
        id INTEGER PRIMARY KEY AUTOINCREMENT, player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        name TEXT NOT NULL, score INTEGER NOT NULL, level INTEGER NOT NULL, class_id INTEGER NOT NULL, class2_id INTEGER NOT NULL DEFAULT -1,
        class_name TEXT NOT NULL, duration INTEGER NOT NULL, kills INTEGER NOT NULL DEFAULT 0, mode TEXT NOT NULL,
        end_reason TEXT NOT NULL, killed_by TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`);
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_scores_score ON scores(score DESC)");
      this.db.exec("CREATE INDEX IF NOT EXISTS idx_scores_player ON scores(player_id, score DESC)");
      const cols = this.db.prepare("PRAGMA table_info(players)").all();
      if (!cols.some((c2) => c2.name === "token")) this.db.exec("ALTER TABLE players ADD COLUMN token TEXT NOT NULL DEFAULT ''");
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  /** Propriétaires de pseudos (nom en minuscules -> jeton), chargés une fois au démarrage. */
  owners() {
    const m = /* @__PURE__ */ new Map();
    for (const r of this.stOwners.all()) m.set(r.name.toLowerCase(), r.token);
    return m;
  }
  /** Un lot de parties dans UNE transaction (un seul fsync). */
  recordGames(games) {
    if (!games.length) return;
    this.db.exec("BEGIN");
    try {
      for (const g of games) {
        this.stUpsert.run({ name: g.name, token: g.token, at: g.at, kills: g.kills, score: g.score, dur: g.duration, level: g.level, cls: g.class_name });
        const pid = this.stFind.get(g.name).id;
        this.stInsert.run({
          pid,
          name: g.name,
          score: g.score,
          level: g.level,
          cid: g.class_id,
          cid2: g.class2_id,
          cname: g.class_name,
          dur: g.duration,
          kills: g.kills,
          mode: g.mode,
          reason: g.reason,
          by: g.killed_by,
          at: g.at
        });
      }
      this.db.exec("COMMIT");
    } catch (e) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
      }
      throw e;
    }
  }
  highScores(limit = 10) {
    return this.stTop.all(Math.max(1, limit));
  }
  playerStats(name) {
    return this.stStats.get(name) ?? null;
  }
  topGames(limit = 10) {
    return this.db.prepare(`SELECT name, score, level, class_name AS class, duration, kills, mode, end_reason, created_at AS at
      FROM scores ORDER BY score DESC, id ASC LIMIT ?`).all(Math.max(1, limit));
  }
  close() {
    this.db.close();
  }
};

// src/server/scores.ts
var ScoreService = class _ScoreService {
  constructor(db, topSize = 10) {
    this.db = db;
    this.topSize = topSize;
    this.owners = db.owners();
    this.refresh();
  }
  static QUEUE_MAX = 5e3;
  static MAX_ATTEMPTS = 3;
  queue = [];
  top = [];
  owners;
  statsCache = /* @__PURE__ */ new Map();
  saved = 0;
  dropped = 0;
  lastFlushMs = 0;
  get topCount() {
    return this.top.length;
  }
  /** Réserve un pseudo pour un jeton. Faux si un autre jeton le possède déjà. */
  claim(name, token) {
    const key = name.toLowerCase();
    const owner = this.owners.get(key);
    if (owner === void 0) {
      this.owners.set(key, token);
      return true;
    }
    return owner === token;
  }
  record(game, token) {
    if (game.score < 1) return;
    if (this.queue.length >= _ScoreService.QUEUE_MAX) {
      this.dropped++;
      return;
    }
    this.queue.push({ ...game, token, tries: 0 });
  }
  get pending() {
    return this.queue.length;
  }
  flush(max = 200) {
    if (!this.queue.length) return 0;
    const batch = this.queue.splice(0, max);
    const t0 = performance.now();
    try {
      this.db.recordGames(batch);
    } catch (e) {
      console.error("[db] \xE9criture impossible :", e.message);
      const retry = batch.filter((g) => ++g.tries < _ScoreService.MAX_ATTEMPTS);
      this.dropped += batch.length - retry.length;
      this.queue = retry.concat(this.queue);
      return 0;
    }
    this.lastFlushMs = performance.now() - t0;
    if (this.lastFlushMs > 20) console.warn(`[db] \xE9criture lente : ${this.lastFlushMs.toFixed(1)} ms pour ${batch.length} parties (voir DIEP_DB)`);
    this.saved += batch.length;
    for (const g of batch) this.statsCache.delete(g.name.toLowerCase());
    this.refresh();
    return batch.length;
  }
  refresh() {
    try {
      this.top = this.db.highScores(this.topSize).map((r) => [String(r.name), Number(r.score), Number(r.level), String(r.class), Number(r.at)]);
    } catch (e) {
      console.error("[db] lecture du classement impossible :", e.message);
    }
  }
  stats(name) {
    const k = name.toLowerCase();
    if (!this.statsCache.has(k)) {
      try {
        this.statsCache.set(k, this.db.playerStats(name));
      } catch {
        return null;
      }
      if (this.statsCache.size > 500) this.statsCache.clear();
    }
    return this.statsCache.get(k) ?? null;
  }
  /** Message {t:'hs'} : classement en cache + record personnel éventuel. */
  payload(name) {
    const msg = { t: "hs", top: this.top };
    if (name) {
      const s = this.stats(name);
      if (s) msg.pb = { score: s.best_score, level: s.best_level, games: s.games, class: s.best_class };
    }
    return JSON.stringify(msg);
  }
};

// src/shared/classes.ts
var FUSION_RATIO = 0.5;
var FUSION_CAP = 1.8;
var BARREL_DEFAULT = {
  k: "b",
  l: 1.75,
  w: 0.84,
  o: 0,
  a: 0,
  d: 0,
  fl: 0,
  dm: 1,
  sp: 1,
  sz: 1,
  sd: 0,
  rl: 1,
  rc: 1,
  n: 1,
  bh: 1,
  tg: 0,
  au: 0,
  dk: 0,
  lf: 1,
  pn: 1,
  ra: 0,
  an: 0,
  ro: 0,
  rg: 480
};
var b = (o = {}) => ({ ...BARREL_DEFAULT, ...o });
var ring = (n, t, start = 0, alt = false) => Array.from({ length: n }, (_, i) => b({ ...t, a: start + 2 * Math.PI * i / n, d: alt ? i % 2 * 0.5 : 0 }));
var twin = (a, t = {}) => [
  b({ a, o: -0.42, w: 0.6, dm: 0.7, d: 0, ...t }),
  b({ a, o: 0.42, w: 0.6, dm: 0.7, d: 0.5 })
];
var auto = (o = {}) => b({ k: "a", l: 0.95, w: 0.5, dm: 0.7, rl: 1.6, rc: 0, ...o });
var defs = [];
function c(id, n, ds, lv, from, bar, o = {}) {
  defs[id] = {
    rl: 1,
    dm: 1,
    sp: 1,
    pn: 1,
    lf: 1,
    sd: 0,
    rc: 45,
    fov: 1,
    mv: 1,
    bd: 1,
    hp: 1,
    rad: 1,
    bh: 1,
    dc: 0,
    dcs: 0,
    shk: 0,
    th: 0,
    st: 0,
    body: 0,
    nec: 0,
    mxb: 7,
    mxg: 7,
    zm: 0,
    tsp: 0,
    ...o,
    id,
    n,
    ds,
    lv,
    from,
    bar,
    up: []
  };
}
var P = Math.PI;
c(0, "Tank", "Le tank de d\xE9part : polyvalent.", 1, [], [b()]);
c(1, "Twin", "Deux canons altern\xE9s : cadence doubl\xE9e, d\xE9g\xE2ts r\xE9duits.", 15, [0], twin(0), { rc: 30 });
c(
  2,
  "Sniper",
  "Champ de vision \xE9largi, balles rapides, tir plus lent.",
  15,
  [0],
  [b({ l: 2.35, w: 0.72 })],
  { rl: 1.5, dm: 1.25, sp: 1.5, pn: 1.3, lf: 1.5, fov: 1.4, rc: 80, shk: 0.3 }
);
c(
  3,
  "Machine Gun",
  "Rafales dispers\xE9es par un canon \xE9vas\xE9.",
  15,
  [0],
  [b({ l: 2, w: 1.1, fl: 0.13, sd: 0.15 })],
  { rl: 0.5, dm: 0.75, sp: 0.95, pn: 0.8, rc: 18 }
);
c(
  4,
  "Flank Guard",
  "Canon avant et canon arri\xE8re : recul quasi nul.",
  15,
  [0],
  [b({ l: 1.95, w: 0.8, dm: 0.85 }), b({ w: 0.8, dm: 0.85, a: P, d: 0.5 })]
);
c(
  5,
  "Triple Shot",
  "Trois canons en \xE9ventail : couvre une large zone.",
  30,
  [1],
  [b({ l: 1.75, w: 0.56, a: -0.5, dm: 0.55, d: 0.5 }), b({ l: 1.75, w: 0.56, a: 0.5, dm: 0.55, d: 0.5 }), b({ l: 1.95, w: 0.56, dm: 0.55 })]
);
c(6, "Quad Tank", "Quatre canons en croix, recul annul\xE9.", 30, [1, 4], ring(4, { l: 1.95, w: 0.84, dm: 0.6 }), { rl: 1.1 });
c(7, "Twin Flank", "Twin \xE0 l'avant et \xE0 l'arri\xE8re.", 30, [1, 4], [...twin(0), ...twin(P, { d: 0.25 })]);
c(
  8,
  "Assassin",
  "Vision et port\xE9e encore accrues, tir tr\xE8s lent.",
  30,
  [2],
  [b({ l: 2.6, w: 0.74 })],
  { rl: 2, dm: 1.5, sp: 1.7, pn: 1.6, lf: 1.6, fov: 1.65, rc: 110, shk: 0.45 }
);
c(
  9,
  "Overseer",
  "Deux spawners de drones (8 max) : clic gauche = attaquer, clic droit = fuir.",
  30,
  [2],
  [b({ k: "d", l: 1.42, w: 1.15, fl: 0.12, a: P / 2 }), b({ k: "d", l: 1.3, w: 1, fl: 0.12, a: -P / 2 })],
  { rl: 2, dc: 8, mv: 0.92, fov: 1.1 }
);
c(
  10,
  "Hunter",
  "Canon \xE0 double charge : rafale de deux balles.",
  30,
  [2],
  [b({ l: 1.85, w: 1.05, dm: 0.9 }), b({ l: 2.25, w: 0.65, d: 0.12, dm: 0.9 })],
  { rl: 1.6, sp: 1.5, pn: 1.3, lf: 1.4, fov: 1.3, rc: 70, shk: 0.3 }
);
c(
  11,
  "Trapper",
  "Pose des pi\xE8ges \xE0 tr\xE8s forte p\xE9n\xE9tration (clic gauche ou droit).",
  30,
  [2],
  [b({ k: "t", l: 1.45, w: 0.8, sp: 0.75, pn: 1.6, dm: 1.2, tg: 2 })],
  { rl: 2, rc: 40 }
);
c(
  12,
  "Destroyer",
  "Un \xE9norme projectile lent, au recul violent.",
  30,
  [3],
  [b({ l: 2, w: 1.4, dm: 4.5, sp: 0.8, pn: 2.5 })],
  { rl: 3.2, rc: 200, shk: 0.7 }
);
c(
  13,
  "Gunner",
  "Quatre mini-canons : tir tr\xE8s rapide, petites balles.",
  30,
  [3],
  [
    b({ o: -0.55, l: 1.45, w: 0.36, dm: 0.4, d: 0, sd: 0.04 }),
    b({ o: 0.55, l: 1.45, w: 0.36, dm: 0.4, d: 0.5, sd: 0.04 }),
    b({ o: -0.2, l: 1.7, w: 0.36, dm: 0.4, d: 0.25, sd: 0.04 }),
    b({ o: 0.2, l: 1.7, w: 0.36, dm: 0.4, d: 0.75, sd: 0.04 })
  ],
  { rl: 0.9, rc: 10, pn: 0.7 }
);
c(
  14,
  "Shotgun",
  "Douze plombs \xE0 grande vitesse qui s'\xE9cartent.",
  30,
  [3],
  [b({ l: 1.8, w: 0.9, n: 12, sd: 0.16, dm: 0.3, sz: 0.45, lf: 0.7 })],
  { rl: 2.3, rc: 90, sp: 1.15, shk: 0.3 }
);
c(
  15,
  "Tri-Angle",
  "Canons arri\xE8re en propulseurs : acc\xE9l\xE8re en tirant.",
  30,
  [4],
  [
    b({ l: 1.8, w: 0.78, dm: 0.85 }),
    b({ l: 1.4, w: 0.6, a: P - 0.55, dm: 0.2, d: 0.5, rc: 2.4, bh: 0.4 }),
    b({ l: 1.4, w: 0.6, a: P + 0.55, dm: 0.2, d: 0.5, rc: 2.4, bh: 0.4 })
  ],
  { mv: 1.15, th: 1, rc: 40 }
);
c(
  16,
  "Auto 3",
  "Trois tourelles automatiques sur un anneau rotatif.",
  30,
  [4],
  [0, 1, 2].map((i) => auto({ ra: 0.78, an: 2 * P * i / 3, ro: 1 })),
  { tsp: 0.8 }
);
c(
  17,
  "Smasher",
  "Sans canon : 10 niveaux en comp\xE9tences corporelles, collisions d\xE9vastatrices.",
  30,
  [0],
  [],
  { bd: 3, hp: 1.3, rad: 1.15, mv: 1.08, body: 1, mxb: 10, mxg: 0, fov: 1.4 }
);
c(
  18,
  "Triplet",
  "Trois canons parall\xE8les : une des cadences les plus \xE9lev\xE9es.",
  45,
  [5],
  [b({ o: -0.5, l: 1.65, w: 0.5, dm: 0.6 }), b({ o: 0.5, l: 1.65, w: 0.5, dm: 0.6 }), b({ l: 1.95, w: 0.5, dm: 0.6, d: 0.5 })],
  { rl: 0.9, rc: 35 }
);
c(
  19,
  "Penta Shot",
  "Cinq canons \xE0 l'avant : barrage de balles, fort recul.",
  45,
  [5],
  [
    b({ l: 1.55, w: 0.5, a: -0.62, dm: 0.5, d: 0.66 }),
    b({ l: 1.55, w: 0.5, a: 0.62, dm: 0.5, d: 0.66 }),
    b({ l: 1.75, w: 0.5, a: -0.31, dm: 0.5, d: 0.33 }),
    b({ l: 1.75, w: 0.5, a: 0.31, dm: 0.5, d: 0.33 }),
    b({ l: 1.95, w: 0.5, dm: 0.5 })
  ],
  { rl: 1.1, rc: 60 }
);
{
  const spread = [];
  for (let i = 5; i >= 1; i--) {
    spread.push(b({ l: 1.5, w: 0.34, a: -0.17 * i, dm: 0.25, pn: 1.4 }), b({ l: 1.5, w: 0.34, a: 0.17 * i, dm: 0.25, pn: 1.4 }));
  }
  spread.push(b({ l: 1.8, w: 0.7, dm: 0.6 }));
  c(20, "Spread Shot", "Onze canons tirant en m\xEAme temps : \xE9norme \xE9ventail.", 45, [5], spread, { rl: 1.6, rc: 8 });
}
c(21, "Octo Tank", "Huit canons : 360\xB0 de balles (touche C : rotation auto).", 45, [6], ring(8, { w: 0.6, dm: 0.55 }, 0, true), { rl: 1.2 });
c(
  22,
  "Auto 5",
  "Cinq tourelles automatiques sur un anneau rotatif.",
  45,
  [6, 16],
  [0, 1, 2, 3, 4].map((i) => auto({ ra: 0.8, an: 2 * P * i / 5, ro: 1 })),
  { tsp: 0.6 }
);
c(
  23,
  "Triple Twin",
  "Trois paires de canons jumel\xE9s \xE0 120\xB0.",
  45,
  [7],
  [...twin(0), ...twin(2 * P / 3, { d: 0.17 }), ...twin(4 * P / 3, { d: 0.33 })],
  { rl: 1.1 }
);
c(
  24,
  "Battleship",
  "Mini-spawners de partisans (vie 4 s) : moiti\xE9 manuels, moiti\xE9 auto.",
  45,
  [7, 9],
  [
    b({ k: "d", l: 1.1, w: 0.6, a: P / 2 - 0.3, dk: 3, au: 0, rl: 0.4 }),
    b({ k: "d", l: 1.1, w: 0.6, a: P / 2 + 0.3, dk: 3, au: 1, rl: 0.4 }),
    b({ k: "d", l: 1.1, w: 0.6, a: -P / 2 + 0.3, dk: 3, au: 0, rl: 0.4 }),
    b({ k: "d", l: 1.1, w: 0.6, a: -P / 2 - 0.3, dk: 3, au: 1, rl: 0.4 })
  ],
  { dc: 14, mv: 0.9 }
);
c(
  25,
  "Ranger",
  "Le plus grand champ de vision du jeu.",
  45,
  [8],
  [b({ l: 2.45, w: 0.78 })],
  { rl: 2.2, dm: 2, sp: 2, pn: 2, lf: 1.9, fov: 1.95, rc: 150, shk: 0.6, mv: 0.9 }
);
c(
  26,
  "Stalker",
  "Invisible si immobile et sans tirer pendant 2 s.",
  45,
  [8],
  [b({ l: 2.5, w: 0.7 })],
  { rl: 1.9, dm: 1.7, sp: 1.8, pn: 1.6, lf: 1.6, fov: 1.65, rc: 100, shk: 0.4, st: 60 }
);
c(
  27,
  "Overlord",
  "Quatre spawners : cadence de drones doubl\xE9e (8 max).",
  45,
  [9],
  ring(4, { k: "d", l: 1.5, w: 1.15, fl: 0.12 }),
  { rl: 1, dc: 8, mv: 0.9, fov: 1.15 }
);
c(
  28,
  "Necromancer",
  "Infecte les carr\xE9s au contact : arm\xE9e de 22 \xE0 36 carr\xE9s.",
  45,
  [9],
  [b({ k: "n", l: 1, w: 1.15, a: P / 2 }), b({ k: "n", l: 1, w: 1.15, a: -P / 2 })],
  { nec: 1, dc: 22, dcs: 2, mv: 0.95, body: 4 }
);
c(
  29,
  "Manager",
  "Un seul spawner (rapide), invisible \xE0 l'arr\xEAt.",
  45,
  [9],
  [b({ k: "d", l: 1.3, w: 1, fl: 0.12, a: P })],
  { rl: 1.1, dc: 8, st: 60, fov: 1.1 }
);
c(
  30,
  "Overtrapper",
  "Lanceur de pi\xE8ges + 4 drones (2 manuels, 2 auto).",
  45,
  [9, 11],
  [
    b({ k: "t", l: 1.45, w: 0.8, sp: 0.75, pn: 1.6, dm: 1.2, tg: 2, rl: 2 }),
    b({ k: "d", l: 1.2, w: 0.9, a: P / 2, au: 0 }),
    b({ k: "d", l: 1.2, w: 0.9, a: -P / 2, au: 0 }),
    b({ k: "d", l: 1.2, w: 0.9, a: P - 0.5, au: 1 }),
    b({ k: "d", l: 1.2, w: 0.9, a: P + 0.5, au: 1 })
  ],
  { rl: 1, dc: 4, rc: 40 }
);
c(
  31,
  "Factory",
  "Fabrique jusqu'\xE0 6 mini-tanks qui suivent le curseur.",
  45,
  [9],
  [b({ k: "d", l: 1.45, w: 1.3, fl: 0.1, dk: 2, sh: "flare" })],
  { rl: 4, dc: 6, mv: 0.9, body: 4 }
);
c(
  32,
  "Predator",
  "Trois canons empil\xE9s. Clic droit : zoom vers le curseur.",
  45,
  [10],
  [b({ l: 1.66, w: 1.4, dm: 0.85 }), b({ l: 1.9, w: 1.05, d: 0.1, dm: 0.85 }), b({ l: 2.25, w: 0.7, d: 0.2, dm: 0.85 })],
  { rl: 1.8, sp: 1.6, pn: 1.4, lf: 1.4, fov: 1.4, rc: 80, shk: 0.4, zm: 1 }
);
c(
  33,
  "Streamliner",
  "Cinq canons courts en cascade : quasi-laser de petites balles.",
  45,
  [10, 13],
  [0, 1, 2, 3, 4].map((i) => b({ l: 1.35 + 0.14 * i, w: 0.42, vw: 0.8 - 0.1 * i, dm: 0.32, d: i * 0.2, sd: 0.03 })),
  { rl: 1, fov: 1.3, rc: 8, pn: 1.2 }
);
c(
  34,
  "Tri-Trapper",
  "Trois lanceurs : pi\xE8ges tripl\xE9s, dur\xE9e r\xE9duite.",
  45,
  [11],
  [
    b({ k: "t", l: 1.4, w: 0.75, sp: 0.75, dm: 1.1, tg: 2 }),
    b({ k: "t", l: 1.4, w: 0.75, sp: 0.75, dm: 1.1, tg: 2, a: -0.7 }),
    b({ k: "t", l: 1.4, w: 0.75, sp: 0.75, dm: 1.1, tg: 2, a: 0.7 })
  ],
  { rl: 1.4, lf: 0.6, rc: 30 }
);
c(
  35,
  "Gunner Trapper",
  "Deux mini-canons devant, lanceur de pi\xE8ges derri\xE8re.",
  45,
  [11, 13],
  [
    b({ o: -0.4, l: 1.65, w: 0.38, dm: 0.4, pn: 2, rl: 1.6 }),
    b({ o: 0.4, l: 1.65, w: 0.38, dm: 0.4, pn: 2, rl: 1.6, d: 0.5 }),
    b({ k: "t", l: 1.4, w: 0.9, a: P, sp: 0.75, dm: 1, tg: 2, rl: 1.4 })
  ],
  { rc: 12 }
);
c(
  36,
  "Mega Trapper",
  "Lanceur g\xE9ant : m\xE9ga-pi\xE8ges tr\xE8s r\xE9sistants.",
  45,
  [11],
  [b({ k: "t", l: 1.9, w: 1.35, sz: 1.5, sp: 0.75, dm: 2, pn: 2, tg: 2 })],
  { rl: 2.4, lf: 0.7, rc: 60 }
);
c(
  37,
  "Auto Trapper",
  "Trapper + tourelle automatique au centre.",
  45,
  [11],
  [b({ k: "t", l: 1.45, w: 0.8, sp: 0.75, pn: 1.6, dm: 1.2, tg: 2 }), auto()],
  { rl: 2, rc: 40 }
);
c(
  38,
  "Hybrid",
  "Canon Destroyer + spawner arri\xE8re (2 drones auto).",
  45,
  [12],
  [b({ l: 2, w: 1.35, dm: 4.5, sp: 0.8, pn: 2.5, rl: 1 }), b({ k: "d", l: 1.2, w: 0.9, a: P, au: 1, rl: 1 })],
  { rl: 3.2, rc: 170, dc: 2, shk: 0.6 }
);
c(
  39,
  "Annihilator",
  "Projectile encore plus gros et plus puissant.",
  45,
  [12],
  [b({ l: 2, w: 1.95, dm: 5.5, sp: 0.8, pn: 3 })],
  { rl: 3.2, rc: 260, shk: 0.9 }
);
c(
  40,
  "Skimmer",
  "Missile acc\xE9l\xE9rant + deux petits canons lat\xE9raux.",
  45,
  [12],
  [
    b({ k: "m", l: 1.9, w: 1.25, fl: 0.22, dm: 2.4, pn: 2 }),
    b({ l: 1.2, w: 0.34, a: P / 2, dm: 0.3, rl: 1.2, rc: 0.4 }),
    b({ l: 1.2, w: 0.34, a: -P / 2, dm: 0.3, rl: 1.2, rc: 0.4, d: 0.5 })
  ],
  { rl: 3, rc: 120, shk: 0.5 }
);
c(
  41,
  "Rocketeer",
  "Missiles ultra-p\xE9n\xE9trants qui acc\xE9l\xE8rent.",
  45,
  [12],
  [b({ k: "m", l: 1.9, w: 1, dm: 1.8, pn: 4, lf: 1.3 }), b({ k: "n", l: 0.9, w: 0.45, a: P })],
  { rl: 2.6, rc: 120, shk: 0.4 }
);
c(
  42,
  "Glider",
  "Missiles \xE0 double propulseur arri\xE8re.",
  45,
  [12],
  [b({ k: "m", l: 1.9, w: 1, dm: 2, pn: 2.5 }), b({ k: "n", l: 0.95, w: 0.35, a: P - 0.6 }), b({ k: "n", l: 0.95, w: 0.35, a: P + 0.6 })],
  { rl: 2.4, rc: 110, shk: 0.4 }
);
c(
  43,
  "Firework",
  "Explose en 16 balles en fin de course.",
  45,
  [12],
  [b({ k: "f", l: 1.9, w: 1, dm: 2, lf: 0.8 })],
  { rl: 2.6, rc: 110, shk: 0.4 }
);
c(
  44,
  "Auto Gunner",
  "Gunner + tourelle automatique au centre.",
  45,
  [13, 16],
  [
    b({ o: -0.55, l: 1.45, w: 0.36, dm: 0.4, d: 0, sd: 0.04 }),
    b({ o: 0.55, l: 1.45, w: 0.36, dm: 0.4, d: 0.5, sd: 0.04 }),
    b({ o: -0.2, l: 1.7, w: 0.36, dm: 0.4, d: 0.25, sd: 0.04 }),
    b({ o: 0.2, l: 1.7, w: 0.36, dm: 0.4, d: 0.75, sd: 0.04 }),
    auto({ rg: 600 })
  ],
  { rl: 1, rc: 10, pn: 0.7, fov: 1.15 }
);
c(
  45,
  "Pellet Shot",
  "Trente plombs d'un coup.",
  45,
  [14],
  [b({ l: 1.8, w: 1.1, n: 30, sd: 0.2, dm: 0.22, sz: 0.4, lf: 0.7 })],
  { rl: 2.4, rc: 120, sp: 1.15, fov: 1.2, shk: 0.4 }
);
c(
  46,
  "Dual-Barrel",
  "Deux fusils : le second tire au clic droit.",
  45,
  [14],
  [
    b({ o: -0.45, l: 1.8, w: 0.7, n: 12, sd: 0.16, dm: 0.3, sz: 0.45, lf: 0.7, tg: 0 }),
    b({ o: 0.45, l: 1.8, w: 0.7, n: 12, sd: 0.16, dm: 0.3, sz: 0.45, lf: 0.7, tg: 1 })
  ],
  { rl: 2, rc: 90, sp: 1.15, shk: 0.3 }
);
c(
  47,
  "Sprayer",
  "Gros canon de mitrailleuse + petit canon pr\xE9cis.",
  45,
  [3],
  [b({ l: 1.75, w: 0.7, fl: 0.3, sd: 0.2, dm: 0.7 }), b({ l: 1.95, w: 0.3, dm: 0.12, rl: 0.5, d: 0.5 })],
  { rl: 0.45, rc: 22, pn: 0.9 }
);
c(
  48,
  "Booster",
  "Quatre propulseurs arri\xE8re : vitesse de pointe.",
  45,
  [15],
  [
    b({ l: 1.8, w: 0.78, dm: 0.85 }),
    b({ l: 1.4, w: 0.55, a: P - 0.35, dm: 0.2, d: 0.5, rc: 2.8, bh: 0.4 }),
    b({ l: 1.4, w: 0.55, a: P + 0.35, dm: 0.2, d: 0.5, rc: 2.8, bh: 0.4 }),
    b({ l: 1.4, w: 0.55, a: P - 0.8, dm: 0.2, d: 0, rc: 2.8, bh: 0.4 }),
    b({ l: 1.4, w: 0.55, a: P + 0.8, dm: 0.2, d: 0, rc: 2.8, bh: 0.4 })
  ],
  { mv: 1.25, th: 1, rc: 40 }
);
c(
  49,
  "Fighter",
  "Tri-Angle avec deux canons lat\xE9raux.",
  45,
  [15],
  [
    b({ l: 1.8, w: 0.78, dm: 0.85 }),
    b({ l: 1.5, w: 0.6, a: P / 2, dm: 0.55, d: 0.25 }),
    b({ l: 1.5, w: 0.6, a: -P / 2, dm: 0.55, d: 0.75 }),
    b({ l: 1.4, w: 0.6, a: P - 0.55, dm: 0.2, d: 0.5, rc: 2.4, bh: 0.4 }),
    b({ l: 1.4, w: 0.6, a: P + 0.55, dm: 0.2, d: 0.5, rc: 2.4, bh: 0.4 })
  ],
  { mv: 1.2, th: 1, rc: 40 }
);
c(
  50,
  "Landmine",
  "Smasher invisible apr\xE8s 13 s d'immobilit\xE9.",
  45,
  [17],
  [],
  { bd: 3, hp: 1.3, rad: 1.15, mv: 1.08, body: 3, mxb: 10, mxg: 0, fov: 1.4, st: 390 }
);
c(
  51,
  "Auto Smasher",
  "Smasher + tourelle auto : 10 niveaux partout.",
  45,
  [17],
  [auto({ rg: 600 })],
  { bd: 2.4, hp: 1.2, rad: 1.15, mv: 1.05, body: 1, mxb: 10, mxg: 10, fov: 1.4 }
);
c(
  52,
  "Spike",
  "D\xE9g\xE2ts de collision maximaux : le plus r\xE9sistant au corps \xE0 corps.",
  45,
  [17],
  [],
  { bd: 4.5, hp: 1.7, rad: 1.2, mv: 1, body: 2, mxb: 10, mxg: 0, fov: 1.4 }
);
c(53, "Auto Tank", "Tank de base + tourelle automatique de soutien.", 45, [0], [b(), auto()]);
var BH = {
  1: 0.8,
  2: 2,
  3: 0.5,
  5: 0.7,
  6: 0.8,
  7: 0.8,
  8: 2.5,
  10: 1.8,
  12: 6,
  13: 0.4,
  14: 0.35,
  15: 0.8,
  16: 0.6,
  18: 0.6,
  19: 0.5,
  20: 0.4,
  21: 0.6,
  22: 0.6,
  23: 0.7,
  25: 3,
  26: 2.2,
  32: 2,
  33: 0.4,
  35: 0.6,
  36: 1.5,
  38: 6,
  39: 8,
  40: 4,
  41: 3,
  42: 3,
  43: 2.5,
  44: 0.4,
  45: 0.3,
  46: 0.35,
  47: 0.5,
  48: 0.8,
  49: 0.8
};
for (const [id, v] of Object.entries(BH)) defs[Number(id)].bh = v;
for (const d of defs) for (const p of d.from) defs[p].up.push(d.id);
var CLASS_COUNT = defs.length;
var hasClass = (id) => Number.isInteger(id) && id >= 0 && id < defs.length;
var getClass = (id) => defs[id] ?? defs[0];
var TIER2_LEVEL = 15;
function blend(p, s, higherIsBetter) {
  if (higherIsBetter) return s <= p ? p : Math.min(p + FUSION_RATIO * (s - p), p * FUSION_CAP);
  return s >= p ? p : Math.max(p + FUSION_RATIO * (s - p), p / FUSION_CAP);
}
function fuse(p, s) {
  const out = { ...p };
  out.n = `${p.n} + ${s.n}`;
  out.ds = `Fusion : canons de ${p.n}, caract\xE9ristiques et capacit\xE9s de ${s.n}.`;
  const hasWeapon = p.bar.some((x) => x.k !== "n");
  const extra = hasWeapon ? s.bar.filter((x) => ["d", "t", "a", "m", "f"].includes(x.k) || x.k === "n" && s.nec === 1) : s.bar;
  out.bar = [...p.bar, ...extra];
  for (const k of ["dm", "sp", "pn", "lf", "bh", "fov", "mv", "bd", "hp"]) out[k] = blend(p[k], s[k], true);
  for (const k of ["rl", "sd", "rc"]) out[k] = blend(p[k], s[k], false);
  for (const k of ["rad", "dc", "dcs", "shk", "th", "nec", "zm", "tsp", "mxb", "mxg"]) out[k] = Math.max(p[k], s[k]);
  const st = [p.st, s.st].filter((v) => v > 0);
  out.st = st.length ? Math.min(...st) : 0;
  out.body = p.body || s.body;
  return out;
}
var fusedCache = /* @__PURE__ */ new Map();
function classOf(a, b2) {
  if (b2 < 0) return getClass(a);
  const key = a * 1e3 + b2;
  let d = fusedCache.get(key);
  if (!d) {
    d = fuse(getClass(a), getClass(b2));
    fusedCache.set(key, d);
  }
  return d;
}

// src/shared/stats.ts
var SUPER_BONUS = 4;
var FRICTION_K = 5;
var FRICTION = Math.exp(-FRICTION_K * DT);
var XP_TABLE = (() => {
  const t = [0, 0];
  for (let l = 2; l <= 45; l++) t[l] = Math.floor(8 * (l - 1) ** 1.8);
  let inc = t[45] - t[44];
  for (let l = 46; l <= MAX_LEVEL; l++) {
    inc *= 1.055;
    t[l] = t[l - 1] + Math.round(inc);
  }
  return t;
})();
var maxHpOf = (level, hpStat, c2) => (50 + 2 * (level - 1) + 20 * hpStat) * c2.hp;
var radiusOf = (level, c2) => (26 + 0.4 * Math.min(level, 45) + 0.1 * Math.max(0, level - 45)) * c2.rad;
var accelOf = (moveStat, c2) => (240 + 22 * moveStat) * c2.mv * FRICTION_K;
var regenOf = (regenStat) => 0.01 + 0.012 * regenStat;
var bodyDamageOf = (bodyStat, c2) => (0.5 + 0.3 * bodyStat) * c2.bd;
var reloadBase = (reloadStat, c2) => 0.5 * 0.87 ** reloadStat * c2.rl;
var statBase = (c2, stat2) => stat2 >= 3 && stat2 <= 6 ? c2.mxg : c2.mxb;
var statMax = (c2, supers, stat2) => statBase(c2, stat2) + (supers.includes(stat2) ? SUPER_BONUS : 0);
function choicesFor(cls, level) {
  return getClass(cls).up.filter((id) => level >= getClass(id).lv);
}
var canFuse = (level, cls, cls2) => level >= MAX_LEVEL && cls2 < 0 && cls !== 0;
var canPickSupers = (cls, supers) => supers.length === 0 && getClass(cls).lv >= 45;
function stepMovement(b2, keys, accel, r, minX = r, maxX = WORLD - r) {
  let ax = (keys & 8 ? 1 : 0) - (keys & 4 ? 1 : 0);
  let ay = (keys & 2 ? 1 : 0) - (keys & 1 ? 1 : 0);
  if (ax !== 0 && ay !== 0) {
    ax *= Math.SQRT1_2;
    ay *= Math.SQRT1_2;
  }
  b2.vx = (b2.vx + ax * accel * DT) * FRICTION;
  b2.vy = (b2.vy + ay * accel * DT) * FRICTION;
  b2.x = Math.min(maxX, Math.max(minX, b2.x + b2.vx * DT));
  b2.y = Math.min(WORLD - r, Math.max(r, b2.y + b2.vy * DT));
}
function xBounds(teams, team, r) {
  if (!teams) return [r, WORLD - r];
  return team === 1 ? [r, WORLD - BASE_W - r] : [BASE_W + r, WORLD - r];
}

// src/server/game/entities.ts
var Player = class {
  // évènements perso (chiffres de dégâts)
  constructor(cid, name, conn, token) {
    this.cid = cid;
    this.name = name;
    this.conn = conn;
    this.token = token;
  }
  id = 0;
  team = 0;
  x = 0;
  y = 0;
  vx = 0;
  vy = 0;
  angle = 0;
  hp = 0;
  maxHp = 0;
  r = 26;
  level = 1;
  xp = 0;
  points = 0;
  cls = 0;
  cls2 = -1;
  keys = 0;
  def = getClass(0);
  // classe effective (fusion comprise), recalculée à chaque évolution
  stats = [0, 0, 0, 0, 0, 0, 0, 0];
  supers = [];
  hasAuto = false;
  away = false;
  // fenêtre sans focus : invulnérable et inactif jusqu'au retour
  fire = false;
  rmb = false;
  wasFiring = false;
  alive = true;
  stealth = false;
  autospin = false;
  dist = 300;
  spinA = 0;
  bcd = [0];
  // recharge de chaque canon (s)
  ta = [];
  // angle de chaque tourelle auto
  tt = [];
  // cible de chaque tourelle auto
  shield = 0;
  lastHitTick = 0;
  lastAttacker = 0;
  drones = 0;
  still = 0;
  kills = 0;
  born = 0;
  inputs = [];
  // file d'entrées reçues, une consommée par tick
  last = { seq: 0, keys: 0, angle: 0, dist: 300, fire: false, rmb: false };
  ack = 0;
  // dernière entrée appliquée (réconciliation côté client)
  ev = [];
};
var Shape = class {
  // position dans la grille persistante (retrait en O(1))
  constructor(id, type, x, y, r, hp, maxHp) {
    this.id = id;
    this.type = type;
    this.x = x;
    this.y = y;
    this.r = r;
    this.hp = hp;
    this.maxHp = maxHp;
  }
  vx = 0;
  vy = 0;
  a = 0;
  spin = 0;
  ox = 0;
  oy = 0;
  tx = 0;
  ty = 0;
  lastAttacker = 0;
  team = 0;
  pt = 0;
  lastHit = 0;
  cell = -1;
  slot = -1;
};
var Bullet = class {
  // retirée du monde (la grille de balles du tick peut encore la contenir)
  constructor(id, owner, team, kind, x, y, vx, vy, r, dmg, pen, life) {
    this.id = id;
    this.owner = owner;
    this.team = team;
    this.kind = kind;
    this.x = x;
    this.y = y;
    this.vx = vx;
    this.vy = vy;
    this.r = r;
    this.dmg = dmg;
    this.pen = pen;
    this.life = life;
    this.px = x;
    this.py = y;
    this.hp = 2 * pen;
  }
  hit = null;
  // cible -> tick du dernier impact (créé à la demande : évite 2 allocations par balle)
  clash = null;
  // balles ennemies déjà percutées
  a = 0;
  spin = 0;
  vmax = 0;
  px;
  py;
  hp;
  // durabilité face aux autres balles
  seg = 0;
  // distance parcourue ce tick
  dead = false;
};
var Drone = class {
  constructor(id, owner, team, x, y, vx, vy, r, hp, maxHp, dmg, speed) {
    this.id = id;
    this.owner = owner;
    this.team = team;
    this.x = x;
    this.y = y;
    this.vx = vx;
    this.vy = vy;
    this.r = r;
    this.hp = hp;
    this.maxHp = maxHp;
    this.dmg = dmg;
    this.speed = speed;
  }
  a = 0;
  orb = 0;
  shootCd = 0;
  lastAttacker = 0;
  ttl = 0;
  kind = 0;
  lastHit = 0;
  au = false;
  tg = null;
};
var Turret = class {
  constructor(id, team, x, y, r = 38) {
    this.id = id;
    this.team = team;
    this.x = x;
    this.y = y;
    this.r = r;
  }
  a = 0;
  cd = 0;
  vx = 0;
  vy = 0;
  hp = 1;
};

// src/server/game/grid.ts
var cellIndex = (x, y) => Math.min(COLS - 1, Math.max(0, y / CELL | 0)) * COLS + Math.min(COLS - 1, Math.max(0, x / CELL | 0));
var DynGrid = class {
  cells = Array.from({ length: COLS * COLS }, () => []);
  touched = [];
  clear() {
    for (const i of this.touched) this.cells[i].length = 0;
    this.touched.length = 0;
  }
  insert(e) {
    const c2 = cellIndex(e.x, e.y);
    const a = this.cells[c2];
    if (a.length === 0) this.touched.push(c2);
    a.push(e);
  }
  cell(c2) {
    return this.cells[c2];
  }
  /** Ajoute dans `out` les entités des cellules couvrant le rectangle. */
  queryBox(x0, y0, x1, y1, out) {
    const cx0 = Math.max(0, x0 / CELL | 0), cx1 = Math.min(COLS - 1, x1 / CELL | 0);
    const cy0 = Math.max(0, y0 / CELL | 0), cy1 = Math.min(COLS - 1, y1 / CELL | 0);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const a = this.cells[cy * COLS + cx];
        for (let i = 0; i < a.length; i++) out.push(a[i]);
      }
    }
  }
};
var ShapeGrid = class {
  cells = Array.from({ length: COLS * COLS }, () => []);
  cell(c2) {
    return this.cells[c2];
  }
  add(s) {
    const c2 = cellIndex(s.x, s.y);
    const a = this.cells[c2];
    s.cell = c2;
    s.slot = a.length;
    a.push(s);
  }
  remove(s) {
    const a = this.cells[s.cell];
    const last = a.pop();
    if (last !== s) {
      a[s.slot] = last;
      last.slot = s.slot;
    }
    s.cell = -1;
  }
  move(s, to) {
    this.remove(s);
    const a = this.cells[to];
    s.cell = to;
    s.slot = a.length;
    a.push(s);
  }
  queryBox(x0, y0, x1, y1, out) {
    const cx0 = Math.max(0, x0 / CELL | 0), cx1 = Math.min(COLS - 1, x1 / CELL | 0);
    const cy0 = Math.max(0, y0 / CELL | 0), cy1 = Math.min(COLS - 1, y1 / CELL | 0);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const a = this.cells[cy * COLS + cx];
        for (let i = 0; i < a.length; i++) out.push(a[i]);
      }
    }
  }
};

// src/server/game/weapons.ts
function updateBarrels(w, p) {
  const cls = p.def;
  const base = reloadBase(p.stats[6], cls);
  const lmb = p.fire, rmb = p.rmb, pressed = lmb || rmb;
  const restage = pressed && !p.wasFiring;
  p.wasFiring = pressed;
  if (pressed) p.shield = 0;
  for (let i = 0; i < cls.bar.length; i++) {
    const bar = cls.bar[i];
    const k = bar.k;
    if (k === "n") continue;
    const rel = Math.max(DT * 1.02, base * bar.rl);
    if (k === "a") {
      updateAutoTurret(w, p, bar, i, rel);
      continue;
    }
    p.bcd[i] -= DT;
    if (p.bcd[i] < -DT) p.bcd[i] = -DT;
    if (restage && bar.d > 0 && p.bcd[i] <= 0) p.bcd[i] = bar.d * rel;
    if (p.bcd[i] > 0) continue;
    if (k === "d") {
      if (p.drones >= cls.dc + cls.dcs * p.stats[6]) continue;
      spawnDrone(w, p, cls, bar);
      p.bcd[i] += rel;
      continue;
    }
    const trigger = bar.tg === 1 ? rmb : bar.tg === 2 ? pressed : lmb;
    if (!trigger) continue;
    const ang = p.angle + bar.a;
    const len = p.r * bar.l, off = bar.o * p.r;
    const cos = Math.cos(ang), sin = Math.sin(ang);
    fireFrom(w, p, cls, bar, p.x + cos * len - sin * off, p.y + sin * len + cos * off, ang, true);
    p.bcd[i] += rel;
  }
}
function updateAutoTurret(w, p, bar, i, rel) {
  const mAng = bar.an + (bar.ro ? p.spinA : 0);
  const mx = p.x + Math.cos(mAng) * bar.ra * p.r, my = p.y + Math.sin(mAng) * bar.ra * p.r;
  let tg = p.tt[i] ?? null;
  if ((w.tickNo + i) % 3 === 0 || !w.validTarget(tg)) {
    tg = w.findTarget(p, mx, my, bar.rg);
    p.tt[i] = tg;
  }
  const cur0 = p.ta[i] ?? p.angle;
  let want = cur0, shoot = false;
  if (p.rmb) want = p.angle + Math.PI;
  else if (p.fire) {
    const cx = p.x + Math.cos(p.angle) * p.dist, cy = p.y + Math.sin(p.angle) * p.dist;
    want = Math.atan2(cy - my, cx - mx);
    shoot = true;
  } else if (tg) {
    want = Math.atan2(tg.y - my, tg.x - mx);
    shoot = true;
  }
  const diff = (want - cur0 + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
  const step = 9 * DT;
  const cur = cur0 + Math.max(-step, Math.min(step, diff));
  p.ta[i] = cur;
  p.bcd[i] -= DT;
  if (p.bcd[i] < -DT) p.bcd[i] = -DT;
  if (shoot && p.bcd[i] <= 0) {
    const len = p.r * bar.l * 0.9;
    fireFrom(w, p, p.def, bar, mx + Math.cos(cur) * len, my + Math.sin(cur) * len, cur, false);
    p.bcd[i] += rel;
  }
}
function fireFrom(w, p, cls, bar, x, y, ang, recoil) {
  const s = p.stats, k = bar.k, n = bar.n, sd = cls.sd + bar.sd;
  for (let j = 0; j < n; j++) {
    let a = ang;
    if (sd > 0) a += (Math.random() - 0.5) * 2 * sd;
    let spd = (560 + 75 * s[3]) * cls.sp * bar.sp * (n > 1 ? 0.85 + 0.3 * Math.random() : 1);
    const dmg = (7 + 3 * s[5]) * cls.dm * bar.dm;
    let pen = (1 + 0.9 * s[4]) * cls.pn * bar.pn;
    const r = Math.max(4, p.r * bar.w * 0.45 * bar.sz);
    let life = 1.8 * cls.lf * bar.lf;
    let kind = 0, vmax = 0;
    if (k === "t") {
      kind = 1;
      pen = (6 + 2.5 * s[4]) * cls.pn * bar.pn;
      life = 12 * cls.lf * bar.lf;
    } else if (k === "m") {
      kind = 2;
      vmax = spd * 1.3;
      spd *= 0.5;
    } else if (k === "f") kind = 3;
    const b2 = new Bullet(w.nextId++, p.id, p.team, kind, x, y, Math.cos(a) * spd, Math.sin(a) * spd, r, dmg, pen, life);
    b2.vmax = vmax;
    b2.hp = 2 * pen * cls.bh * bar.bh;
    if (kind === 1) {
      b2.a = a;
      b2.spin = (Math.random() - 0.5) * 2;
    }
    w.bullets.set(b2.id, b2);
    if (recoil && j === 0) {
      const rc = cls.rc * bar.rc;
      p.vx -= Math.cos(ang) * rc;
      p.vy -= Math.sin(ang) * rc;
    }
  }
}
function spawnDrone(w, p, cls, bar) {
  const s = p.stats, ang = p.angle + bar.a, len = p.r * bar.l, kind = bar.dk;
  let r, hp, dmg, spd, ttl = 0;
  switch (kind) {
    case 2:
      r = p.r * 0.55;
      hp = 25 + 8 * s[4];
      dmg = 0.4 + 0.1 * s[5];
      spd = 190 + 25 * s[3];
      break;
    // mini-tank
    case 3:
      r = p.r * 0.28;
      hp = 4;
      dmg = 0.2 + 0.05 * s[5];
      spd = 330;
      ttl = 120;
      break;
    // partisan : vie courte
    default:
      r = p.r * 0.42;
      hp = 10 + 5 * s[4];
      dmg = 0.25 + 0.1 * s[5];
      spd = 210 + 32 * s[3];
  }
  dmg *= cls.dm * bar.dm;
  spd *= cls.sp * bar.sp;
  const d = new Drone(w.nextId++, p.id, p.team, p.x + Math.cos(ang) * len, p.y + Math.sin(ang) * len, Math.cos(ang) * 260, Math.sin(ang) * 260, r, hp, hp, dmg, spd);
  d.kind = kind;
  d.au = bar.au === 1;
  d.ttl = ttl;
  d.a = ang;
  d.orb = Math.random() * 2 * Math.PI;
  w.drones.set(d.id, d);
  p.drones++;
}
function updateDrones(w) {
  const t = w.tickNo, lim = w.size;
  for (const [id, d] of w.drones) {
    const o = w.byId.get(d.owner);
    if (!o || !o.alive) {
      w.drones.delete(id);
      continue;
    }
    if (d.ttl > 0 && --d.ttl <= 0) {
      d.hp = 0;
      continue;
    }
    const cx = o.x + Math.cos(o.angle) * o.dist, cy = o.y + Math.sin(o.angle) * o.dist;
    const retarget = (d.id + t) % 4 === 0 || !w.validTarget(d.tg);
    let tx, ty;
    if (!d.au && o.rmb) {
      const dx2 = o.x - cx, dy2 = o.y - cy, l = Math.max(1, Math.hypot(dx2, dy2));
      tx = o.x + dx2 / l * 240;
      ty = o.y + dy2 / l * 240;
      d.tg = null;
    } else if (!d.au && o.fire) {
      if (retarget) d.tg = w.findTarget(d, cx, cy, 320);
      tx = d.tg ? d.tg.x : cx;
      ty = d.tg ? d.tg.y : cy;
    } else {
      if (retarget) d.tg = w.findTarget(d, o.x, o.y, 380);
      if (d.tg) {
        tx = d.tg.x;
        ty = d.tg.y;
      } else {
        const ang = d.orb + t * 0.04, rad = 90 + d.id % 3 * 24;
        tx = o.x + Math.cos(ang) * rad;
        ty = o.y + Math.sin(ang) * rad;
      }
    }
    const dx = tx - d.x, dy = ty - d.y, dist = Math.hypot(dx, dy);
    let wx = 0, wy = 0;
    if (dist > 1) {
      const sp = Math.min(d.speed, dist * 4);
      wx = dx / dist * sp;
      wy = dy / dist * sp;
    }
    const k = Math.min(1, 5 * DT);
    d.vx += (wx - d.vx) * k;
    d.vy += (wy - d.vy) * k;
    d.x = Math.min(lim, Math.max(0, d.x + d.vx * DT));
    d.y = Math.min(lim, Math.max(0, d.y + d.vy * DT));
    if (d.vx * d.vx + d.vy * d.vy > 400) d.a = Math.atan2(d.vy, d.vx);
    if (d.kind === 2) {
      d.shootCd -= DT;
      const tg = d.tg;
      if (tg && d.shootCd <= 0) {
        const ang = Math.atan2(tg.y - d.y, tg.x - d.x);
        const b2 = new Bullet(
          w.nextId++,
          d.owner,
          d.team,
          0,
          d.x + Math.cos(ang) * d.r,
          d.y + Math.sin(ang) * d.r,
          Math.cos(ang) * 520,
          Math.sin(ang) * 520,
          6,
          d.dmg * 9,
          1,
          1.1
        );
        w.bullets.set(b2.id, b2);
        d.shootCd = 0.7;
      }
    }
  }
}
function removeDronesOf(w, pid) {
  for (const [id, d] of w.drones) if (d.owner === pid) w.drones.delete(id);
  const o = w.byId.get(pid);
  if (o) o.drones = 0;
}
function tryInfect(w, m, sq) {
  const owner = m instanceof Player ? m : m instanceof Drone && m.kind === 1 ? w.byId.get(m.owner) : void 0;
  if (!owner || !owner.alive) return false;
  const cls = owner.def;
  if (cls.nec !== 1 || owner.drones >= cls.dc + cls.dcs * owner.stats[6]) return false;
  const s = owner.stats;
  const hp = 15 + 6 * s[4];
  const d = new Drone(w.nextId++, owner.id, owner.team, sq.x, sq.y, 0, 0, 22, hp, hp, (0.15 + 0.06 * s[5]) * cls.dm, (150 + 25 * s[3]) * cls.sp);
  d.kind = 1;
  d.a = sq.a;
  d.orb = Math.random() * 2 * Math.PI;
  w.drones.set(d.id, d);
  owner.drones++;
  sq.hp = -1;
  sq.lastAttacker = -1;
  w.hitShapes.set(sq.id, sq);
  return true;
}

// src/server/game/world.ts
var MAX_R = 64;
var SHIELD_TICKS = 90;
var ALPHA_RESPAWN = 30 * 45;
var CLASH_K = 0.15;
var INPUT_QUEUE_MAX = 6;
var World = class {
  constructor(mode, onGameOver = null) {
    this.onGameOver = onGameOver;
    this.teams = mode === "teams";
    const area = (WORLD / 4e3) ** 2;
    for (const t of [2, 3, 4, 6]) this.targets[t] = Math.round(SHAPES[t].target * area);
    if (this.teams) this.buildBases();
    this.spawnShapes(true);
    this.spawnAlpha();
  }
  size = WORLD;
  teams;
  players = /* @__PURE__ */ new Map();
  // cid -> joueur
  byId = /* @__PURE__ */ new Map();
  // id d'entité -> joueur vivant
  bullets = /* @__PURE__ */ new Map();
  drones = /* @__PURE__ */ new Map();
  hitShapes = /* @__PURE__ */ new Map();
  turrets = [];
  tickNo = 0;
  nextId = 1;
  lastTickMs = 0;
  sgrid = new ShapeGrid();
  dyn = new DynGrid();
  bgrid = new DynGrid();
  crashers = /* @__PURE__ */ new Map();
  alpha = null;
  alphaAt = 0;
  counts = { 2: 0, 3: 0, 4: 0, 6: 0 };
  targets = {};
  bases = [];
  fx = [];
  activeMask = new Uint8Array(COLS * COLS);
  activeList = [];
  moveShapes = [];
  moveTo = [];
  qa = [];
  // tableaux de travail réutilisés (aucune allocation par requête)
  qb = [];
  qd = [];
  qs = [];
  qbl = [];
  w = new Writer();
  lbW = new Writer(512);
  lbBytes = new Uint8Array(0);
  get mode() {
    return this.teams ? "teams" : "ffa";
  }
  get shapeCount() {
    return this.counts[2] + this.counts[3] + this.counts[4] + this.counts[6];
  }
  // ================================================================== API réseau
  join(cid, conn, name, token) {
    const prev = this.players.get(cid);
    if (prev?.alive) return null;
    const p = new Player(cid, name, conn, token);
    p.id = this.nextId++;
    p.born = performance.now();
    p.team = this.teams ? prev ? prev.team : this.smallerTeam() : 0;
    [p.x, p.y] = this.spawnPos(p.team);
    p.shield = SHIELD_TICKS;
    p.lastHitTick = this.tickNo;
    this.recalc(p);
    p.hp = p.maxHp;
    this.resetBarrels(p);
    this.players.set(cid, p);
    this.byId.set(p.id, p);
    conn.send(JSON.stringify({ t: "sp", id: p.id, w: WORLD, md: this.mode, tm: p.team, bs: this.bases }));
    const roster = [];
    for (const q of this.players.values()) if (q.alive) roster.push([q.id, q.name, q.team]);
    conn.send(JSON.stringify({ t: "nms", l: roster }));
    const hello = JSON.stringify({ t: "nms", l: [[p.id, p.name, p.team]] });
    for (const q of this.players.values()) if (q !== p && q.alive) q.conn.send(hello);
    return p;
  }
  leave(cid) {
    const p = this.players.get(cid);
    if (!p) return;
    if (p.alive) {
      this.gameOver(p, "quit", "");
      this.forget(p);
    }
    removeDronesOf(this, p.id);
    this.byId.delete(p.id);
    this.players.delete(cid);
  }
  input(cid, msg) {
    const p = this.players.get(cid);
    if (!p || !p.alive) return;
    if (p.inputs.length >= INPUT_QUEUE_MAX) p.inputs.shift();
    p.inputs.push(msg);
  }
  upgrade(cid, stat2) {
    const p = this.players.get(cid);
    if (!p || !p.alive || !Number.isInteger(stat2) || stat2 < 0 || stat2 > 7 || p.points < 1) return;
    if (p.stats[stat2] >= statMax(p.def, p.supers, stat2)) return;
    p.stats[stat2]++;
    p.points--;
    this.recalc(p);
  }
  evolve(cid, cls) {
    const p = this.players.get(cid);
    if (!p || !p.alive || p.cls2 >= 0 || !hasClass(cls) || !choicesFor(p.cls, p.level).includes(cls)) return;
    p.cls = cls;
    this.recalc(p);
    if (p.def.mxg === 0) {
      for (let i = 3; i <= 6; i++) {
        p.points += p.stats[i];
        p.stats[i] = 0;
      }
    }
    this.resetBarrels(p);
  }
  /** Spécialisation finale : 3 compétences distinctes gagnent +4 crans maximum (définitif). */
  setSupers(cid, list) {
    const p = this.players.get(cid);
    if (!p || !p.alive || !canPickSupers(p.cls, p.supers) || !Array.isArray(list)) return;
    const ids = /* @__PURE__ */ new Set();
    for (const v of list) {
      if (!Number.isInteger(v) || v < 0 || v > 7) return;
      ids.add(v);
    }
    if (ids.size !== 3) return;
    for (const i of ids) if (statBase(p.def, i) < 1) return;
    p.supers = [...ids].sort((a, b2) => a - b2);
  }
  /** Seconde évolution (niveau 100) : fusionne une 2e classe avec la 1re. Définitif. */
  fuse(cid, cls2) {
    const p = this.players.get(cid);
    if (!p || !p.alive || !canFuse(p.level, p.cls, p.cls2) || !hasClass(cls2) || cls2 === p.cls || classOf(cls2, -1).lv < TIER2_LEVEL) return;
    p.cls2 = cls2;
    this.recalc(p);
    this.resetBarrels(p);
  }
  /** Fenêtre du joueur sans focus : il devient invulnérable, intangible et inactif jusqu'à son retour. */
  setAway(cid, away) {
    const p = this.players.get(cid);
    if (!p || !p.alive || p.away === away) return;
    p.away = away;
    if (away) {
      p.inputs.length = 0;
      p.fire = p.rmb = false;
      p.wasFiring = false;
    }
  }
  /** Un joueur absent (et ses drones) n'inflige ni ne subit rien, ne peut être ciblé ni touché. */
  inert(e) {
    if (e instanceof Player) return e.away;
    if (e instanceof Drone) return this.byId.get(e.owner)?.away === true;
    return false;
  }
  toggleSpin(cid) {
    const p = this.players.get(cid);
    if (p?.alive) p.autospin = !p.autospin;
  }
  // ================================================================== boucle de jeu
  tick() {
    if (this.players.size === 0) return;
    const t0 = performance.now();
    this.tickNo++;
    this.updatePlayers();
    this.computeActive();
    this.updateShapes();
    updateDrones(this);
    this.updateBullets();
    this.buildGrids();
    this.updateCrashers();
    this.updateTurrets();
    this.collideBodies();
    this.collideBulletClashes();
    this.collideBullets();
    this.resolveDeaths();
    this.spawnShapes(false);
    this.broadcast();
    this.lastTickMs = performance.now() - t0;
  }
  // ------------------------------------------------------------------ joueurs
  updatePlayers() {
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const cls = p.def;
      const inp = p.inputs.shift();
      if (inp) {
        p.last = inp;
        p.ack = inp.seq;
      }
      const i = p.last;
      p.keys = p.away ? 0 : i.keys;
      p.dist = i.dist;
      p.fire = !p.away && i.fire;
      p.rmb = !p.away && i.rmb;
      if (p.autospin) p.angle += 2.2 * DT;
      else p.angle = i.angle;
      p.spinA += cls.tsp * DT;
      const [minX, maxX] = xBounds(this.teams, p.team, p.r);
      stepMovement(p, p.keys, accelOf(p.stats[7], cls), p.r, minX, maxX);
      if (this.teams) this.pushOutOfTurrets(p);
      if (p.shield > 0) p.shield--;
      let regen = regenOf(p.stats[0]);
      const inBase = this.teams && this.inOwnBase(p);
      if (inBase) regen = Math.max(regen, 0.08);
      if (p.hp < p.maxHp && (inBase || this.tickNo - p.lastHitTick > 90)) p.hp = Math.min(p.maxHp, p.hp + p.maxHp * regen * DT);
      if (cls.st > 0 && !p.fire && !p.rmb && p.vx * p.vx + p.vy * p.vy < 625) p.still++;
      else p.still = 0;
      p.stealth = cls.st > 0 && p.still >= cls.st;
      if (!p.away) updateBarrels(this, p);
    }
  }
  pushOutOfTurrets(p) {
    for (const t of this.turrets) {
      const dx = p.x - t.x;
      if (dx > 200 || dx < -200) continue;
      const dy = p.y - t.y, d2 = dx * dx + dy * dy, rr = p.r + t.r;
      if (d2 >= rr * rr) continue;
      const d = Math.sqrt(d2) || 1;
      p.x += dx / d * (rr - d);
      p.y += dy / d * (rr - d);
    }
  }
  // ------------------------------------------------------------------ polygones, projectiles, IA
  /** Cellules à simuler : celles qui touchent la zone visible (+ marge) d'au moins un joueur. */
  computeActive() {
    for (const c2 of this.activeList) this.activeMask[c2] = 0;
    this.activeList.length = 0;
    const last = COLS - 1;
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const hw = VIEW_W / 2 * p.def.fov + VIEW_MARGIN + 300, hh = VIEW_H / 2 * p.def.fov + VIEW_MARGIN + 300;
      const cx0 = Math.max(0, (p.x - hw) / CELL | 0), cx1 = Math.min(last, (p.x + hw) / CELL | 0);
      const cy0 = Math.max(0, (p.y - hh) / CELL | 0), cy1 = Math.min(last, (p.y + hh) / CELL | 0);
      for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
        const c2 = cy * COLS + cx;
        if (!this.activeMask[c2]) {
          this.activeMask[c2] = 1;
          this.activeList.push(c2);
        }
      }
    }
  }
  /** Ne simule que les polygones des cellules actives : le coût ne dépend pas de la taille de la carte. */
  updateShapes() {
    const f = Math.exp(-2.5 * DT), w = WORLD;
    this.moveShapes.length = 0;
    this.moveTo.length = 0;
    for (const cell of this.activeList) {
      const bucket = this.sgrid.cell(cell);
      for (let i = 0; i < bucket.length; i++) {
        const s = bucket[i];
        s.x += (s.vx + s.ox) * DT;
        s.y += (s.vy + s.oy) * DT;
        s.vx *= f;
        s.vy *= f;
        s.a += s.spin * DT;
        if (s.x < s.r) {
          s.x = s.r;
          s.ox = Math.abs(s.ox);
        }
        if (s.x > w - s.r) {
          s.x = w - s.r;
          s.ox = -Math.abs(s.ox);
        }
        if (s.y < s.r) {
          s.y = s.r;
          s.oy = Math.abs(s.oy);
        }
        if (s.y > w - s.r) {
          s.y = w - s.r;
          s.oy = -Math.abs(s.oy);
        }
        if (s.hp < s.maxHp && s.hp > 0 && this.tickNo - s.lastHit > 900) s.hp = Math.min(s.maxHp, s.hp + s.maxHp * 0.05 * DT);
        const nc = cellIndex(s.x, s.y);
        if (nc !== cell) {
          this.moveShapes.push(s);
          this.moveTo.push(nc);
        }
      }
    }
    for (let i = 0; i < this.moveShapes.length; i++) this.sgrid.move(this.moveShapes[i], this.moveTo[i]);
    const a = this.alpha;
    if (a) {
      a.a += a.spin * DT;
      if (a.hp < a.maxHp && a.hp > 0 && this.tickNo - a.lastHit > 900) a.hp = Math.min(a.maxHp, a.hp + a.maxHp * 0.02 * DT);
    }
  }
  updateBullets() {
    const lim = WORLD + 50;
    for (const b2 of this.bullets.values()) {
      b2.px = b2.x;
      b2.py = b2.y;
      b2.life -= DT;
      if (b2.kind === 1) {
        const f = Math.exp(-2.2 * DT);
        b2.vx *= f;
        b2.vy *= f;
        b2.a += b2.spin * DT;
      } else if (b2.kind === 2 && b2.vx * b2.vx + b2.vy * b2.vy < b2.vmax * b2.vmax) {
        const g = 1 + 2.4 * DT;
        b2.vx *= g;
        b2.vy *= g;
      }
      b2.x += b2.vx * DT;
      b2.y += b2.vy * DT;
      b2.seg = Math.hypot(b2.vx, b2.vy) * DT;
      if (b2.life <= 0 || b2.x < -50 || b2.y < -50 || b2.x > lim || b2.y > lim) {
        if (b2.kind === 3) this.explode(b2);
        this.removeBullet(b2);
      }
    }
  }
  removeBullet(b2) {
    b2.dead = true;
    this.bullets.delete(b2.id);
  }
  /** Feu d'artifice : 16 petites balles radiales. */
  explode(b2) {
    for (let i = 0; i < 16; i++) {
      const a = 2 * Math.PI * i / 16;
      const c2 = new Bullet(this.nextId++, b2.owner, b2.team, 0, b2.x, b2.y, Math.cos(a) * 380, Math.sin(a) * 380, Math.max(4, b2.r * 0.35), b2.dmg * 0.3, 1, 0.6);
      this.bullets.set(c2.id, c2);
    }
    this.fx.push([EV_EXPLOSION, b2.x, b2.y, 2, 30, b2.team]);
  }
  /** Crashers : patrouillent près du centre, chargent le joueur le plus proche à vue. */
  updateCrashers() {
    const c2 = WORLD / 2, sc = WORLD / 4e3;
    for (const s of this.crashers.values()) {
      if ((s.id + this.tickNo) % 3 !== 0 || !this.activeMask[s.cell]) continue;
      let best = null, bd = 700 * 700;
      this.query(s.x, s.y, 700, false, this.qa);
      for (const e of this.qa) {
        if (!(e instanceof Player) || e.stealth || e.away) continue;
        const dx = e.x - s.x, dy = e.y - s.y, d2 = dx * dx + dy * dy;
        if (d2 < bd) {
          bd = d2;
          best = e;
        }
      }
      if (best) {
        const d = Math.max(1, Math.sqrt(bd));
        s.ox = (best.x - s.x) / d * 215;
        s.oy = (best.y - s.y) / d * 215;
      } else {
        let dx = s.tx - s.x, dy = s.ty - s.y;
        if (s.pt <= this.tickNo || dx * dx + dy * dy < 2500) {
          const a = Math.random() * 2 * Math.PI, rad = 900 * sc * Math.sqrt(Math.random());
          s.tx = c2 + Math.cos(a) * rad;
          s.ty = c2 + Math.sin(a) * rad;
          s.pt = this.tickNo + 90 + Math.floor(Math.random() * 150);
          dx = s.tx - s.x;
          dy = s.ty - s.y;
        }
        const d = Math.max(1, Math.hypot(dx, dy));
        s.ox = dx / d * 70;
        s.oy = dy / d * 70;
      }
      s.a = Math.atan2(s.oy, s.ox);
    }
  }
  /** Tourelles de base (mode Équipes) : tirent sur l'ennemi le plus proche. */
  updateTurrets() {
    for (const t of this.turrets) {
      t.cd -= DT;
      let best = null, bd = 720 * 720;
      this.query(t.x, t.y, 720, false, this.qa);
      for (const e of this.qa) {
        if (!(e instanceof Player) || e.stealth || e.away || e.team === t.team) continue;
        const dx = e.x - t.x, dy = e.y - t.y, d2 = dx * dx + dy * dy;
        if (d2 < bd) {
          bd = d2;
          best = e;
        }
      }
      if (!best) continue;
      t.a = Math.atan2(best.y - t.y, best.x - t.x);
      if (t.cd <= 0) {
        const b2 = new Bullet(this.nextId++, t.id, t.team, 0, t.x + Math.cos(t.a) * 52, t.y + Math.sin(t.a) * 52, Math.cos(t.a) * 650, Math.sin(t.a) * 650, 9, 9, 1.5, 1.3);
        this.bullets.set(b2.id, b2);
        t.cd = 0.45;
      }
    }
  }
  // ================================================================== grilles et requêtes
  buildGrids() {
    this.dyn.clear();
    this.bgrid.clear();
    for (const p of this.players.values()) if (p.alive) this.dyn.insert(p);
    for (const d of this.drones.values()) this.dyn.insert(d);
    for (const b2 of this.bullets.values()) this.bgrid.insert(b2);
  }
  /** Remplit `out` (vidé avant) avec les entités dont le centre est proche du cercle ; $shapes=false ignore les polygones. */
  query(x, y, rad, shapes, out) {
    const m = rad + MAX_R;
    out.length = 0;
    this.queryBox(x - m, y - m, x + m, y + m, shapes, out);
  }
  queryBox(x0, y0, x1, y1, shapes, out) {
    if (shapes && this.alpha) out.push(this.alpha);
    this.dyn.queryBox(x0, y0, x1, y1, out);
    if (shapes) this.sgrid.queryBox(x0, y0, x1, y1, out);
  }
  /** Cible ennemie la plus proche de (cx, cy) dans le rayon donné. */
  findTarget(src, cx, cy, range) {
    let best = null, bd = Infinity;
    this.query(cx, cy, range, true, this.qb);
    for (const e of this.qb) {
      if (e.hp <= 0 || e instanceof Player && (e.stealth || !e.alive) || this.inert(e) || this.friendly(src, e)) continue;
      const dx = e.x - cx, dy = e.y - cy, d2 = dx * dx + dy * dy, lim = range + e.r;
      if (d2 <= lim * lim && d2 < bd) {
        bd = d2;
        best = e;
      }
    }
    return best;
  }
  validTarget(t) {
    if (!t || t.hp <= 0) return false;
    return !this.inert(t) && (!(t instanceof Player) || t.alive && !t.stealth);
  }
  // ================================================================== collisions
  ownerOf(e) {
    return e instanceof Player ? e.id : e instanceof Drone ? e.owner : -e.id;
  }
  friendly(a, b2) {
    return this.ownerOf(a) === this.ownerOf(b2) || a.team !== 0 && a.team === b2.team;
  }
  invMass(e) {
    if (e instanceof Player) return 1;
    if (e instanceof Drone) return 2.5;
    return e.type === 5 ? 0.01 : e.type === 4 ? 0.9 : 1.4;
  }
  contactDmg(e) {
    return e instanceof Player ? bodyDamageOf(e.stats[2], e.def) : e instanceof Drone ? e.dmg : SHAPES[e.type].dmg;
  }
  attrib(e) {
    return e instanceof Player ? e.id : e instanceof Drone ? e.owner : 0;
  }
  /** Sépare deux corps selon leur masse et leur transmet une impulsion. */
  push(a, b2, nx, ny, ov) {
    const ia = this.invMass(a), ib = this.invMass(b2), sa = ia / (ia + ib), sb = 1 - sa;
    a.x -= nx * ov * sa;
    a.y -= ny * ov * sa;
    b2.x += nx * ov * sb;
    b2.y += ny * ov * sb;
    a.vx -= nx * ov * 6 * sa;
    a.vy -= ny * ov * 6 * sa;
    b2.vx += nx * ov * 6 * sb;
    b2.vy += ny * ov * 6 * sb;
  }
  dealDamage(t, dmg, by) {
    if (t instanceof Player) {
      this.hurt(t, dmg, by > 0 ? this.byId.get(by) ?? null : null);
      return;
    }
    t.hp -= dmg;
    t.lastHit = this.tickNo;
    if (t instanceof Shape) this.hitShapes.set(t.id, t);
    if (by > 0) t.lastAttacker = by;
  }
  hurt(p, dmg, by) {
    if (p.shield > 0 || p.away) return;
    p.hp -= dmg;
    p.lastHitTick = this.tickNo;
    p.still = 0;
    if (by) p.lastAttacker = by.id;
  }
  collideBodies() {
    const movers = [];
    for (const p of this.players.values()) if (p.alive) movers.push(p);
    for (const d of this.drones.values()) movers.push(d);
    for (const m of movers) {
      if (m.hp <= 0 || this.inert(m)) continue;
      this.query(m.x, m.y, m.r, true, this.qa);
      for (let i = 0; i < this.qa.length; i++) {
        const o = this.qa[i];
        if (o === m || o.hp <= 0 || this.inert(o)) continue;
        const dx0 = o.x - m.x, dy0 = o.y - m.y, rr = m.r + o.r, d2 = dx0 * dx0 + dy0 * dy0;
        if (d2 >= rr * rr) continue;
        if (!(o instanceof Shape) && o.id < m.id) continue;
        if (o instanceof Shape && o.type === 2 && tryInfect(this, m, o)) continue;
        const friendly = this.friendly(m, o);
        if (friendly && !(m instanceof Player && o instanceof Player)) continue;
        let dx = dx0, dy = dy0, d = Math.sqrt(d2);
        if (d < 0.01) {
          dx = 1;
          dy = 0;
          d = 1;
        }
        this.push(m, o, dx / d, dy / d, rr - d);
        if (friendly) continue;
        this.dealDamage(o, this.contactDmg(m), this.attrib(m));
        this.dealDamage(m, this.contactDmg(o), this.attrib(o));
      }
    }
  }
  /**
   * Balle contre balle : deux projectiles de joueurs (ou équipes) différents se percutent ; chacun perd (dégâts de
   * l'autre x CLASH_K) de durabilité. Grille de balles du tick, voisinage 3x3, chaque paire testée une fois (id croissant),
   * puis approche minimale exacte des deux trajectoires linéaires : pas d'effet tunnel même à haute vitesse.
   */
  collideBulletClashes() {
    if (this.bullets.size < 2) return;
    const last = COLS - 1;
    let sparks = 0;
    for (const b2 of this.bullets.values()) {
      if (b2.hp <= 0) continue;
      const cx = Math.min(last, Math.max(0, b2.x / CELL | 0)), cy = Math.min(last, Math.max(0, b2.y / CELL | 0));
      for (let ny = Math.max(0, cy - 1); ny <= Math.min(last, cy + 1); ny++) {
        for (let nx = Math.max(0, cx - 1); nx <= Math.min(last, cx + 1); nx++) {
          const cell = this.bgrid.cell(ny * COLS + nx);
          for (let k = 0; k < cell.length; k++) {
            const o = cell[k];
            if (o.id <= b2.id || o.dead || o.hp <= 0 || b2.hp <= 0) continue;
            if (o.owner === b2.owner || b2.team !== 0 && o.team === b2.team) continue;
            const dx = o.x - b2.x, dy = o.y - b2.y, reach = b2.r + o.r + b2.seg + o.seg;
            if (dx * dx + dy * dy > reach * reach || b2.clash?.has(o.id)) continue;
            const rx = o.px - b2.px, ry = o.py - b2.py, vx = o.x - o.px - (b2.x - b2.px), vy = o.y - o.py - (b2.y - b2.py), v2 = vx * vx + vy * vy;
            const t = v2 > 1e-6 ? Math.max(0, Math.min(1, -(rx * vx + ry * vy) / v2)) : 0;
            const mx = rx + vx * t, my = ry + vy * t, rr = b2.r + o.r;
            if (mx * mx + my * my > rr * rr) continue;
            (b2.clash ??= /* @__PURE__ */ new Set()).add(o.id);
            b2.hp -= o.dmg * CLASH_K;
            o.hp -= b2.dmg * CLASH_K;
            for (const x of [b2, o]) {
              if (x.hp > 0) continue;
              if (x.kind === 3) this.explode(x);
              this.removeBullet(x);
              if (sparks++ < 12) this.fx.push([EV_SPARK, (x.x + x.px) / 2, (x.y + x.py) / 2, 0, 0, 0]);
            }
          }
        }
      }
    }
  }
  collideBullets() {
    for (const b2 of this.bullets.values()) {
      if (b2.dead) continue;
      const trap = b2.kind === 1;
      const sx = b2.x - b2.px, sy = b2.y - b2.py, seg2 = sx * sx + sy * sy, seg = Math.sqrt(seg2);
      this.query(b2.px + sx / 2, b2.py + sy / 2, b2.r + seg / 2, true, this.qa);
      for (let i = 0; i < this.qa.length; i++) {
        const t = this.qa[i];
        if (t.hp <= 0 || this.ownerOf(t) === b2.owner || b2.team !== 0 && t.team === b2.team) continue;
        if (t instanceof Player && !t.alive || this.inert(t)) continue;
        const last = b2.hit?.get(t.id) ?? -999;
        if (trap ? last + 12 > this.tickNo : last !== -999) continue;
        const u = seg2 > 1e-4 ? Math.max(0, Math.min(1, ((t.x - b2.px) * sx + (t.y - b2.py) * sy) / seg2)) : 1;
        const bx = b2.px + sx * u, by = b2.py + sy * u, dx = t.x - bx, dy = t.y - by, rr = t.r + b2.r, d2 = dx * dx + dy * dy;
        if (d2 > rr * rr) continue;
        (b2.hit ??= /* @__PURE__ */ new Map()).set(t.id, this.tickNo);
        const dmg = trap ? b2.dmg * 0.6 : b2.dmg;
        let res;
        if (t instanceof Player) {
          res = 2;
          this.hurt(t, dmg, this.byId.get(b2.owner) ?? null);
        } else {
          res = t instanceof Drone ? 1 : SHAPES[t.type].res;
          t.hp -= dmg;
          t.lastHit = this.tickNo;
          t.lastAttacker = b2.owner;
          if (t instanceof Shape) this.hitShapes.set(t.id, t);
        }
        const k = 0.03 * this.invMass(t);
        t.vx += b2.vx * k;
        t.vy += b2.vy * k;
        if (trap) {
          const d = Math.max(1, Math.sqrt(d2)), ov = rr - d, f = 0.5 * Math.min(1, this.invMass(t));
          t.x += dx / d * ov * f;
          t.y += dy / d * ov * f;
        }
        this.numEvent(b2.owner, t, bx, by, dmg);
        b2.pen -= res;
        if (b2.pen <= 0) {
          if (b2.kind === 3) this.explode(b2);
          this.removeBullet(b2);
          break;
        }
      }
    }
  }
  /** Chiffres de dégâts flottants : seulement pour l'attaquant et la victime. */
  numEvent(ownerId, t, x, y, dmg) {
    const n = Math.max(1, Math.round(dmg));
    const o = this.byId.get(ownerId);
    if (o && o.ev.length < 12) o.ev.push([EV_DAMAGE, x, y, n, 0, 0]);
    if (t instanceof Player && t.shield <= 0 && t.ev.length < 12) t.ev.push([EV_DAMAGE, x, y, n, 1, 0]);
  }
  // ================================================================== morts, XP, progression
  resolveDeaths() {
    for (const [id, s] of this.hitShapes) {
      if (s.hp > 0) continue;
      if (s.lastAttacker >= 0) {
        const k = this.byId.get(s.lastAttacker);
        if (k?.alive) this.addXp(k, SHAPES[s.type].xp);
        this.fx.push([EV_EXPLOSION, s.x, s.y, s.type, s.r, 0]);
      }
      if (s.type === 5) {
        this.alpha = null;
        this.alphaAt = this.tickNo + ALPHA_RESPAWN;
      } else {
        this.counts[s.type]--;
        this.sgrid.remove(s);
        this.crashers.delete(id);
      }
    }
    this.hitShapes.clear();
    for (const [id, d] of this.drones) {
      if (d.hp > 0) continue;
      const o = this.byId.get(d.owner);
      if (o) o.drones = Math.max(0, o.drones - 1);
      this.drones.delete(id);
    }
    for (const p of this.players.values()) if (p.alive && p.hp <= 0) this.kill(p);
  }
  kill(v) {
    v.alive = false;
    removeDronesOf(this, v.id);
    this.byId.delete(v.id);
    this.fx.push([EV_EXPLOSION, v.x, v.y, 0, v.r, v.team]);
    const k = this.byId.get(v.lastAttacker);
    if (k?.alive) {
      this.addXp(k, (v.xp >> 1) + 30);
      k.kills++;
    }
    this.gameOver(v, "death", k?.name ?? "");
    v.conn.send(JSON.stringify({ t: "d", k: k?.name ?? "", s: v.xp, l: v.level }));
    this.forget(v);
  }
  /** Prévient les autres joueurs que cet id n'existe plus (nettoyage de leur table de pseudos). */
  forget(p) {
    const msg = JSON.stringify({ t: "lv", i: p.id });
    for (const q of this.players.values()) if (q !== p) q.conn.send(msg);
  }
  addXp(p, xp) {
    p.xp += xp;
    while (p.level < MAX_LEVEL && p.xp >= XP_TABLE[p.level + 1]) {
      p.level++;
      p.points++;
    }
    this.recalc(p);
  }
  recalc(p) {
    p.def = classOf(p.cls, p.cls2);
    p.hasAuto = p.def.bar.some((b2) => b2.k === "a");
    const old = p.maxHp;
    p.maxHp = maxHpOf(p.level, p.stats[1], p.def);
    p.hp = Math.min(p.maxHp, p.hp + Math.max(0, p.maxHp - old));
    p.r = radiusOf(p.level, p.def);
  }
  resetBarrels(p) {
    const n = Math.max(1, p.def.bar.length);
    p.bcd = new Array(n).fill(0);
    p.ta = new Array(n).fill(p.angle);
    p.tt = [];
  }
  gameOver(p, reason, killer) {
    if (!this.onGameOver) return;
    try {
      this.onGameOver({
        name: p.name,
        score: p.xp,
        level: p.level,
        class_id: p.cls,
        class2_id: p.cls2,
        class_name: p.def.n,
        duration: Math.round((performance.now() - p.born) / 1e3),
        kills: p.kills,
        mode: this.mode,
        reason,
        killed_by: killer,
        at: Math.floor(Date.now() / 1e3)
      }, p.token);
    } catch (e) {
      console.error("[score]", e.message);
    }
  }
  // ================================================================== apparition des PNJ
  spawnShapes(all) {
    for (const type of [2, 3, 4, 6]) {
      const missing = this.targets[type] - this.counts[type];
      if (missing <= 0) continue;
      const n = all ? missing : Math.random() < 0.25 ? Math.min(missing, 1 + Math.floor(missing / 40)) : 0;
      for (let i = 0; i < n; i++) this.spawnShape(type);
    }
    if (!all && !this.alpha && this.tickNo >= this.alphaAt) this.spawnAlpha();
  }
  spawnShape(type) {
    const def = SHAPES[type], c2 = WORLD / 2, sc = WORLD / 4e3;
    let x = 0, y = 0;
    for (let tr = 0; tr < 8; tr++) {
      const a = Math.random() * 2 * Math.PI;
      let d = -1;
      if (type === 4) d = (260 + 740 * Math.random() ** 1.5) * sc;
      else if (type === 3) d = (500 + 1100 * Math.sqrt(Math.random())) * sc;
      else if (type === 6) d = (200 + 700 * Math.sqrt(Math.random())) * sc;
      if (d < 0) {
        x = 80 + Math.random() * (WORLD - 160);
        y = 80 + Math.random() * (WORLD - 160);
      } else {
        x = c2 + Math.cos(a) * d;
        y = c2 + Math.sin(a) * d;
      }
      if (!this.teams || x > BASE_W + 70 && x < WORLD - BASE_W - 70) break;
    }
    const s = new Shape(this.nextId++, type, x, y, def.r, def.hp, def.hp);
    s.tx = x;
    s.ty = y;
    if (type !== 6) {
      s.a = Math.random() * 2 * Math.PI;
      s.spin = Math.random() - 0.5;
      s.ox = (Math.random() - 0.5) * 16;
      s.oy = (Math.random() - 0.5) * 16;
    }
    this.sgrid.add(s);
    if (type === 6) this.crashers.set(s.id, s);
    this.counts[type]++;
  }
  spawnAlpha() {
    const def = SHAPES[5], c2 = WORLD / 2;
    const s = new Shape(this.nextId++, 5, c2, c2, def.r, def.hp, def.hp);
    s.a = Math.random() * 2 * Math.PI;
    s.spin = 0.12;
    this.alpha = s;
  }
  // ================================================================== mode Équipes
  buildBases() {
    const w = WORLD, bw = BASE_W;
    this.bases = [[0, 0, bw, w, 1], [w - bw, 0, w, w, 2]];
    for (let i = 0; i < 8; i++) {
      const y = w * (i + 0.5) / 8;
      this.turrets.push(new Turret(this.nextId++, 1, bw - 40, y), new Turret(this.nextId++, 2, w - bw + 40, y));
    }
  }
  smallerTeam() {
    const n = [0, 0, 0];
    for (const p of this.players.values()) if (p.team > 0) n[p.team]++;
    return n[1] <= n[2] ? 1 : 2;
  }
  spawnPos(team) {
    const y = 200 + Math.random() * (WORLD - 400);
    if (!this.teams) return [200 + Math.random() * (WORLD - 400), y];
    return [team === 1 ? 60 + Math.random() * (BASE_W - 160) : WORLD - BASE_W + 100 + Math.random() * (BASE_W - 160), y];
  }
  inOwnBase(p) {
    return p.team === 1 ? p.x < BASE_W : p.x > WORLD - BASE_W;
  }
  // ================================================================== réseau : un snapshot binaire par joueur, filtré par viewport
  broadcast() {
    if (this.tickNo % 6 === 0) this.buildLeaderboard();
    const sendLb = this.tickNo % 6 === 0;
    const fx = this.fx;
    this.fx = [];
    const w = this.w;
    for (const p of this.players.values()) {
      if (!p.alive) {
        p.ev.length = 0;
        continue;
      }
      const cls = p.def, fov = cls.fov;
      let vx = p.x, vy = p.y;
      if (cls.zm === 1 && p.rmb) {
        const off = Math.min(p.dist, 900) * 0.9;
        vx += Math.cos(p.angle) * off;
        vy += Math.sin(p.angle) * off;
      }
      const hw = VIEW_W / 2 * fov + VIEW_MARGIN, hh = VIEW_H / 2 * fov + VIEW_MARGIN;
      const x0 = vx - hw, x1 = vx + hw, y0 = vy - hh, y1 = vy + hh;
      w.reset();
      w.u8(MSG_UPDATE);
      w.u32(this.tickNo);
      writeMe(w, {
        x: p.x,
        y: p.y,
        vx: p.vx,
        vy: p.vy,
        ack: p.ack,
        hp: Math.max(0, Math.round(p.hp)),
        mh: Math.round(p.maxHp),
        xp: p.xp,
        lv: p.level,
        pt: p.points,
        st: p.stats,
        c: p.cls,
        c2: p.cls2,
        dr: p.drones,
        sp: p.supers,
        fl: (p.shield > 0 ? 1 : 0) | (p.stealth ? 2 : 0) | (p.away ? 4 : 0)
      });
      const countAt = w.p;
      w.u16(0);
      let count = 0;
      const dq = this.qd;
      dq.length = 0;
      this.dyn.queryBox(x0, y0, x1, y1, dq);
      for (const e of dq) {
        if (e.x < x0 || e.x > x1 || e.y < y0 || e.y > y1) continue;
        if (e instanceof Player) {
          if (e.stealth && e !== p) continue;
          writeTank(w, e, e.hasAuto || e.def.tsp > 0);
        } else {
          writeDrone(w, e.id, e.x, e.y, e.a, e.r, Math.round(e.hp / e.maxHp * 100), e.owner, e.kind, e.team);
        }
        count++;
      }
      const sq = this.qs;
      sq.length = 0;
      this.sgrid.queryBox(x0, y0, x1, y1, sq);
      if (this.alpha) sq.push(this.alpha);
      for (const s of sq) {
        if (s.x < x0 || s.x > x1 || s.y < y0 || s.y > y1) continue;
        writeShape(w, s.type, s.id, s.x, s.y, s.a, Math.max(0, Math.round(s.hp / s.maxHp * 100)));
        count++;
      }
      const bq = this.qbl;
      bq.length = 0;
      this.bgrid.queryBox(x0, y0, x1, y1, bq);
      for (const b2 of bq) {
        if (b2.dead || b2.x < x0 || b2.x > x1 || b2.y < y0 || b2.y > y1) continue;
        const type = b2.kind === 0 ? T.Bullet : b2.kind === 1 ? T.Trap : T.Missile;
        writeBullet(w, type, b2.id, b2.x, b2.y, b2.kind === 1 ? b2.a : Math.atan2(b2.vy, b2.vx), b2.r, b2.owner, b2.team);
        count++;
      }
      for (const t of this.turrets) {
        if (t.x >= x0 && t.x <= x1 && t.y >= y0 && t.y <= y1) {
          writeTurret(w, t.id, t.x, t.y, t.a, t.r, t.team);
          count++;
        }
      }
      w.dv.setUint16(countAt, count);
      const evAt = w.p;
      w.u8(0);
      let ne = 0;
      for (const e of p.ev) {
        writeEvent(w, e);
        ne++;
      }
      p.ev.length = 0;
      for (const f of fx) {
        if (ne >= 40) break;
        if (f[1] >= x0 && f[1] <= x1 && f[2] >= y0 && f[2] <= y1) {
          writeEvent(w, f);
          ne++;
        }
      }
      w.dv.setUint8(evAt, ne);
      if (sendLb) w.raw(this.lbBytes);
      else w.u8(255);
      p.conn.send(w.take());
    }
  }
  buildLeaderboard() {
    const alive = [];
    for (const p of this.players.values()) if (p.alive) alive.push(p);
    alive.sort((a, b2) => b2.xp - a.xp);
    const lw = this.lbW;
    lw.reset();
    const n = Math.min(5, alive.length);
    lw.u8(n);
    for (let i = 0; i < n; i++) {
      lw.u32(alive[i].id);
      lw.u32(alive[i].xp);
      lw.u8(alive[i].team);
    }
    if (this.teams) {
      const t = [0, 0];
      for (const p of alive) t[p.team - 1] += p.xp;
      lw.u8(1);
      lw.u32(t[0]);
      lw.u32(t[1]);
    } else lw.u8(0);
    this.lbBytes = lw.take();
  }
};

// src/server/index.ts
var PORT = Number(process.env.PORT || process.env.WS_PORT || 8080);
var MAX_CONN = Number(process.env.MAX_CONN || 64);
var MAX_CONN_PER_IP = Number(process.env.MAX_CONN_PER_IP || 8);
var PUBLIC_DIR = resolve(fileURLToPath(new URL("../public", import.meta.url)));
var scores = null;
try {
  const db = new Database(process.env.DIEP_DB || resolve("database.db"));
  scores = new ScoreService(db);
  console.log(`Base SQLite : ${db.path} (journal ${db.journalMode}, ${scores.topCount} score(s) au classement)`);
} catch (e) {
  console.error("[db] persistance d\xE9sactiv\xE9e :", e.message);
}
var worlds = {
  ffa: new World("ffa", (g, token) => scores?.record(g, token)),
  teams: new World("teams", (g, token) => scores?.record(g, token))
};
var MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".map": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};
var http = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://x");
    const rel = normalize(decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname));
    const file = join(PUBLIC_DIR, rel);
    if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + sep)) {
      res.writeHead(403).end();
      return;
    }
    const data = await readFile(file);
    res.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(data);
  } catch {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Introuvable");
  }
});
var Bucket = class {
  constructor(rate, burst) {
    this.rate = rate;
    this.burst = burst;
    this.tokens = burst;
  }
  tokens;
  last = performance.now();
  take() {
    const now = performance.now();
    this.tokens = Math.min(this.burst, this.tokens + (now - this.last) / 1e3 * this.rate);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
};
var clients = /* @__PURE__ */ new Map();
var perIp = /* @__PURE__ */ new Map();
var nextCid = 0;
var wss = new WebSocketServer({
  server: http,
  maxPayload: 512,
  perMessageDeflate: false,
  verifyClient: ({ req, origin }) => {
    if (clients.size >= MAX_CONN) return false;
    if (!origin) return true;
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  }
});
var cleanName = (s) => typeof s === "string" ? s.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u2028-\u202E]/g, "").trim().slice(0, NAME_MAX) : "";
wss.on("connection", (ws, req) => {
  const ip = req.socket.remoteAddress ?? "?";
  const n = (perIp.get(ip) ?? 0) + 1;
  if (n > MAX_CONN_PER_IP) {
    ws.close(1013, "trop de connexions");
    return;
  }
  perIp.set(ip, n);
  ws.binaryType = "nodebuffer";
  const c2 = { cid: ++nextCid, ws, ip, room: null, token: "", inputs: new Bucket(45, 70), texts: new Bucket(15, 30), lastHs: 0, strikes: 0 };
  clients.set(ws, c2);
  const conn = {
    send(data) {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (typeof data !== "string" && ws.bufferedAmount > 512 * 1024) return;
      ws.send(data);
    }
  };
  ws.on("message", (raw, isBinary) => {
    const bucket = isBinary ? c2.inputs : c2.texts;
    if (!bucket.take()) {
      if (++c2.strikes > 300) ws.close(1008, "spam");
      return;
    }
    if (isBinary) {
      const msg = decodeInput(raw);
      if (msg && c2.room) worlds[c2.room].input(c2.cid, msg);
      return;
    }
    let d;
    try {
      d = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!d || typeof d !== "object") return;
    switch (d.t) {
      case "hs": {
        const now = performance.now();
        if (now - c2.lastHs < 1e3) return;
        c2.lastHs = now;
        conn.send(scores ? scores.payload(cleanName(d.n)) : '{"t":"hs","top":[],"off":1}');
        return;
      }
      case "j": {
        const mode = d.m === "teams" ? "teams" : "ffa";
        const token = typeof d.k === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(d.k) ? d.k : "";
        let name = cleanName(d.n) || `Tank${c2.cid}`;
        if (scores) {
          if (!token) {
            conn.send(JSON.stringify({ t: "err", m: "Client invalide" }));
            return;
          }
          if (!scores.claim(name, token)) {
            conn.send(JSON.stringify({ t: "err", m: `Le pseudo \xAB ${name} \xBB appartient \xE0 un autre joueur` }));
            return;
          }
        }
        if (c2.room && c2.room !== mode) worlds[c2.room].leave(c2.cid);
        c2.room = mode;
        c2.token = token;
        if (!worlds[mode].join(c2.cid, conn, name, token)) return;
        return;
      }
    }
    const world = c2.room ? worlds[c2.room] : null;
    if (!world) return;
    switch (d.t) {
      case "s":
        world.upgrade(c2.cid, Number(d.i));
        break;
      case "c":
        world.evolve(c2.cid, Number(d.c));
        break;
      case "z":
        world.toggleSpin(c2.cid);
        break;
      case "w":
        world.setAway(c2.cid, d.v === 1 || d.v === true);
        break;
      case "f":
        world.fuse(c2.cid, Number(d.c));
        break;
      case "x":
        world.setSupers(c2.cid, d.s);
        break;
    }
  });
  const close = () => {
    if (!clients.delete(ws)) return;
    if (c2.room) worlds[c2.room].leave(c2.cid);
    const left = (perIp.get(ip) ?? 1) - 1;
    if (left <= 0) perIp.delete(ip);
    else perIp.set(ip, left);
  };
  ws.on("close", close);
  ws.on("error", close);
});
var STEP_MS = 1e3 / TICK_RATE;
var nextAt = performance.now();
var stat = { n: 0, sum: 0, max: 0 };
function loop() {
  const now = performance.now();
  let steps = 0;
  while (now >= nextAt && steps < 3) {
    const t0 = performance.now();
    for (const [mode, w] of Object.entries(worlds)) {
      try {
        w.tick();
      } catch (e) {
        console.error(`[tick ${mode}]`, e);
      }
    }
    const ms = performance.now() - t0;
    stat.n++;
    stat.sum += ms;
    stat.max = Math.max(stat.max, ms);
    nextAt += STEP_MS;
    steps++;
  }
  if (now >= nextAt) nextAt = now + STEP_MS;
  setTimeout(loop, Math.max(0, nextAt - performance.now()));
}
setInterval(() => {
  if (stat.n > 0 && (process.env.DIEP_PERF || stat.max > 25 || stat.sum / stat.n > 15)) {
    console.warn(`[perf] tick moyen ${(stat.sum / stat.n).toFixed(1)} ms, max ${stat.max.toFixed(1)} ms (budget ${STEP_MS.toFixed(0)} ms)`);
  }
  stat = { n: 0, sum: 0, max: 0 };
}, 1e4).unref();
if (scores) setInterval(() => scores.flush(), 2e3).unref();
var stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log("\nArr\xEAt : sauvegarde des scores...");
  for (const w of Object.values(worlds)) for (const cid of [...w.players.keys()]) w.leave(cid);
  scores?.flush(Number.MAX_SAFE_INTEGER);
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
http.listen(PORT, "0.0.0.0", () => {
  console.log(`Diep.LAN : http://localhost:${PORT} - salles FFA + \xC9quipes - ${TICK_RATE} Hz`);
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list ?? []) if (i.family === "IPv4" && !i.internal) console.log(`  Amis sur le r\xE9seau local : http://${i.address}:${PORT}`);
  }
  loop();
});
//# sourceMappingURL=server.js.map
