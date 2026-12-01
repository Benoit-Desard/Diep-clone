// src/server/bots.ts
import { WebSocket } from "ws";

// src/shared/consts.ts
var TICK_RATE = 30;
var DT = 1 / TICK_RATE;
var WORLD = 9e3;
var CELL = 256;
var COLS = Math.ceil(WORLD / CELL);
var T = { Tank: 0, Bullet: 1, Square: 2, Triangle: 3, Pentagon: 4, Alpha: 5, Crasher: 6, Turret: 7, Drone: 8, Trap: 9, Missile: 10 };

// src/shared/proto.ts
var MSG_UPDATE = 1;
var MSG_INPUT = 1;
var EV_DAMAGE = 1;
var EV_EXPLOSION = 2;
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
  raw(b) {
    this.buf.set(b, this.p);
    this.p += b.length;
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
function encodeInput(w, i) {
  w.reset();
  w.u8(MSG_INPUT);
  w.u16(i.seq & 65535);
  w.u8(i.keys & 15);
  w.u16(encAngle(i.angle));
  w.u16(clamp(Math.round(i.dist), 0, 2500));
  w.u8((i.fire ? 1 : 0) | (i.rmb ? 2 : 0));
  return w.take();
}
function readMe(r) {
  const m = {
    x: r.f32(),
    y: r.f32(),
    vx: r.f32(),
    vy: r.f32(),
    ack: r.u16(),
    hp: r.u16(),
    mh: r.u16(),
    xp: r.u32(),
    lv: r.u8(),
    pt: r.u8(),
    st: [],
    c: 0,
    c2: -1,
    dr: 0,
    sp: [],
    fl: 0
  };
  for (let i = 0; i < 8; i++) m.st.push(r.u8());
  m.c = r.u8();
  m.c2 = r.i8();
  m.dr = r.u8();
  const mask = r.u8();
  for (let i = 0; i < 8; i++) if (mask & 1 << i) m.sp.push(i);
  m.fl = r.u8();
  return m;
}
function decodeUpdate(buf) {
  const r = new Reader(buf);
  if (r.left < 5 || r.u8() !== MSG_UPDATE) return null;
  const tick = r.u32();
  const me = readMe(r);
  const n = r.u16();
  const ents = [];
  for (let k = 0; k < n; k++) {
    const t = r.u8(), i = r.u32(), x = r.u16() / 4, y = r.u16() / 4, a = decAngle(r.u16());
    const e = { i, t, x, y, a, r: 0, hp: 100, tm: 0, o: 0, k: 0, c: 0, c2: -1, l: 1, fl: 0, ta: null, sa: 0 };
    if (t === T.Tank) {
      e.r = r.u8() / 2;
      e.hp = r.u8();
      e.c = r.u8();
      e.c2 = r.i8();
      e.l = r.u8();
      e.tm = r.u8();
      e.fl = r.u8();
      const nt = r.u8();
      if (nt > 0) {
        e.ta = [];
        for (let j = 0; j < nt; j++) e.ta.push(decAngle(r.u8() << 8));
      }
      e.sa = decAngle(r.u8() << 8);
    } else if (t === T.Bullet || t === T.Trap || t === T.Missile) {
      e.r = r.u8() / 3;
      e.o = r.u32();
      e.tm = r.u8();
    } else if (t === T.Drone) {
      e.r = r.u8() / 3;
      e.hp = r.u8();
      e.o = r.u32();
      e.k = r.u8();
      e.tm = r.u8();
    } else if (t === T.Turret) {
      e.r = r.u8();
      e.tm = r.u8();
    } else {
      e.hp = r.u8();
    }
    ents.push(e);
  }
  const ne = r.u8();
  const evs = [];
  for (let k = 0; k < ne; k++) {
    const kind = r.u8(), x = r.u16(), y = r.u16();
    if (kind === EV_DAMAGE) evs.push([kind, x, y, r.u16(), r.u8(), 0]);
    else if (kind === EV_EXPLOSION) evs.push([kind, x, y, r.u8(), r.u8(), r.u8()]);
    else evs.push([kind, x, y, 0, 0, 0]);
  }
  const nl = r.u8();
  let lb = null, teams = null;
  if (nl !== 255) {
    lb = [];
    for (let k = 0; k < nl; k++) lb.push({ id: r.u32(), xp: r.u32(), tm: r.u8() });
    if (r.u8()) teams = [r.u32(), r.u32()];
  }
  return { tick, me, ents, evs, lb, teams };
}

// src/server/bots.ts
var N = Number(process.argv[2] || 20);
var MODE = process.argv[3] === "teams" ? "teams" : "ffa";
var SECONDS = Number(process.argv[4] || 30);
var url = `ws://localhost:${process.env.PORT || 8080}`;
var bytes = 0;
var msgs = 0;
var deaths = 0;
var maxEnts = 0;
for (let i = 0; i < N; i++) {
  const ws = new WebSocket(url);
  const w = new Writer(64);
  let seq = 0, angle = Math.random() * 6, keys = 0, t = 0;
  ws.on("open", () => {
    ws.send(JSON.stringify({ t: "j", n: `bot${i}`, m: MODE, k: `bottoken${String(i).padStart(4, "0")}` }));
    const iv = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return clearInterval(iv);
      if (t++ % 20 === 0) {
        angle = Math.random() * 6.28;
        keys = Math.floor(Math.random() * 16);
      }
      ws.send(encodeInput(w, { seq: ++seq, keys, angle, dist: 300, fire: true, rmb: false }));
      if (t % 30 === 0) ws.send(JSON.stringify({ t: "s", i: Math.floor(Math.random() * 8) }));
    }, 1e3 / 30);
  });
  ws.on("message", (data, isBinary) => {
    bytes += data.length;
    msgs++;
    if (isBinary) {
      const u = decodeUpdate(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
      if (u) maxEnts = Math.max(maxEnts, u.ents.length);
    } else {
      try {
        if (JSON.parse(data.toString()).t === "d") {
          deaths++;
          ws.send(JSON.stringify({ t: "j", n: `bot${i}`, m: MODE, k: `bottoken${String(i).padStart(4, "0")}` }));
        }
      } catch {
      }
    }
  });
  ws.on("error", (e) => console.error("bot", i, e.message));
}
setTimeout(() => {
  console.log(`${N} bots, ${SECONDS}s : ${(bytes / SECONDS / 1024).toFixed(0)} Ko/s au total (${(bytes / SECONDS / N / 1024).toFixed(1)} Ko/s par joueur), ${msgs} messages, ${deaths} morts, max ${maxEnts} entit\xE9s visibles`);
  process.exit(0);
}, SECONDS * 1e3);
//# sourceMappingURL=bots.js.map
