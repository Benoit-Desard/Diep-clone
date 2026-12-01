// src/server/scores-cli.ts
import { existsSync } from "node:fs";

// src/server/db.ts
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
var SCHEMA_VERSION = 2;
var Database = class {
  constructor(path2) {
    this.path = path2;
    if (path2 !== ":memory:") mkdirSync(dirname(path2), { recursive: true });
    this.db = new DatabaseSync(path2);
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
      if (!cols.some((c) => c.name === "token")) this.db.exec("ALTER TABLE players ADD COLUMN token TEXT NOT NULL DEFAULT ''");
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
  highScores(limit2 = 10) {
    return this.stTop.all(Math.max(1, limit2));
  }
  playerStats(name) {
    return this.stStats.get(name) ?? null;
  }
  topGames(limit2 = 10) {
    return this.db.prepare(`SELECT name, score, level, class_name AS class, duration, kills, mode, end_reason, created_at AS at
      FROM scores ORDER BY score DESC, id ASC LIMIT ?`).all(Math.max(1, limit2));
  }
  close() {
    this.db.close();
  }
};

// src/server/scores-cli.ts
var path = process.env.DIEP_DB || "database.db";
if (!existsSync(path)) {
  console.error(`Aucune base trouv\xE9e (${path}). Lance d'abord le serveur.`);
  process.exit(1);
}
var db = new Database(path);
var limit = /^\d+$/.test(process.argv[2] ?? "") ? Number(process.argv[2]) : 10;
var fmt = (t) => t > 0 ? new Date(t * 1e3).toLocaleString("fr-FR") : "-";
if (process.argv[3]) {
  const s = db.playerStats(process.argv[3]);
  if (!s) console.log(`Pseudo inconnu : ${process.argv[3]}`);
  else console.log(`${s.name} : ${s.games} parties, ${s.kills} \xE9liminations, meilleur score ${s.best_score} (niveau ${s.best_level}, ${s.best_class}, le ${fmt(s.best_at)}), ${Math.floor(s.total_time / 60)} min de jeu`);
} else {
  console.log("== Meilleurs joueurs ==");
  db.highScores(limit).forEach((r, i) => console.log(`${String(i + 1).padStart(2)}. ${r.name.padEnd(15)} ${String(r.score).padStart(8)} pts  niv. ${String(r.level).padEnd(3)} ${r.class.padEnd(28)} ${fmt(r.at)}  (${r.games} parties)`));
  console.log("\n== Meilleures parties ==");
  db.topGames(limit).forEach((r, i) => console.log(`${String(i + 1).padStart(2)}. ${String(r.name).padEnd(15)} ${String(r.score).padStart(8)} pts  niv. ${r.level}  ${r.class}  ${r.duration}s  ${r.kills} kills  ${r.mode}`));
}
//# sourceMappingURL=scores-cli.js.map
