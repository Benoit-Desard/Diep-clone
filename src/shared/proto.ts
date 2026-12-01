/**
 * Protocole réseau.
 *  - Serveur -> client : snapshot BINAIRE (type 1) par tick ; messages rares en JSON texte.
 *  - Client -> serveur : entrée BINAIRE (9 octets) ; messages rares en JSON texte.
 * Encodage et décodage sont ici, côte à côte, pour qu'ils ne divergent jamais.
 */
import { T } from './consts';

export const MSG_UPDATE = 1;
export const MSG_INPUT = 1;
export const EV_DAMAGE = 1, EV_EXPLOSION = 2, EV_SPARK = 3;
const TAU = Math.PI * 2;

export class Writer {
  buf: Uint8Array;
  dv: DataView;
  p = 0;
  constructor(size = 1 << 17) { this.buf = new Uint8Array(size); this.dv = new DataView(this.buf.buffer); }
  reset(): void { this.p = 0; }
  u8(v: number): void { this.dv.setUint8(this.p++, v); }
  i8(v: number): void { this.dv.setInt8(this.p++, v); }
  u16(v: number): void { this.dv.setUint16(this.p, v); this.p += 2; }
  u32(v: number): void { this.dv.setUint32(this.p, v >>> 0); this.p += 4; }
  f32(v: number): void { this.dv.setFloat32(this.p, v); this.p += 4; }
  raw(b: Uint8Array): void { this.buf.set(b, this.p); this.p += b.length; }
  /** Copie des octets écrits (le tampon interne est réutilisé). */
  take(): Uint8Array { return this.buf.slice(0, this.p); }
}

export class Reader {
  dv: DataView;
  p = 0;
  constructor(buf: ArrayBuffer | Uint8Array) {
    this.dv = buf instanceof Uint8Array ? new DataView(buf.buffer, buf.byteOffset, buf.byteLength) : new DataView(buf);
  }
  get left(): number { return this.dv.byteLength - this.p; }
  u8(): number { return this.dv.getUint8(this.p++); }
  i8(): number { return this.dv.getInt8(this.p++); }
  u16(): number { const v = this.dv.getUint16(this.p); this.p += 2; return v; }
  u32(): number { const v = this.dv.getUint32(this.p); this.p += 4; return v; }
  f32(): number { const v = this.dv.getFloat32(this.p); this.p += 4; return v; }
}

const encAngle = (a: number) => (((a % TAU) + TAU) % TAU * (65535 / TAU)) | 0;
const decAngle = (v: number) => v * (TAU / 65535);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const encPos = (v: number) => clamp(Math.round(v * 4), 0, 65535);

// ------------------------------------------------------------------ client -> serveur : entrée
export interface InputMsg { seq: number; keys: number; angle: number; dist: number; fire: boolean; rmb: boolean }

export function encodeInput(w: Writer, i: InputMsg): Uint8Array {
  w.reset();
  w.u8(MSG_INPUT); w.u16(i.seq & 0xffff); w.u8(i.keys & 15);
  w.u16(encAngle(i.angle)); w.u16(clamp(Math.round(i.dist), 0, 2500)); w.u8((i.fire ? 1 : 0) | (i.rmb ? 2 : 0));
  return w.take();
}

export function decodeInput(buf: Uint8Array): InputMsg | null {
  if (buf.byteLength !== 9 || buf[0] !== MSG_INPUT) return null;
  const r = new Reader(buf);
  r.u8();
  const seq = r.u16(), keys = r.u8() & 15, angle = decAngle(r.u16()), dist = r.u16(), f = r.u8();
  return { seq, keys, angle, dist: Math.min(dist, 2500), fire: (f & 1) !== 0, rmb: (f & 2) !== 0 };
}

// ------------------------------------------------------------------ serveur -> client : snapshot
export interface MeView {
  x: number; y: number; vx: number; vy: number; ack: number; hp: number; mh: number; xp: number; lv: number; pt: number;
  st: number[]; c: number; c2: number; dr: number; sp: number[]; fl: number;
}
export interface TankView {
  id: number; x: number; y: number; angle: number; r: number; hp: number; maxHp: number; cls: number; cls2: number; level: number;
  team: number; shield: number; stealth: boolean; away: boolean; ta: readonly number[]; spinA: number;
}
export interface Ent {
  i: number; t: number; x: number; y: number; a: number; r: number; hp: number; tm: number; o: number; k: number;
  c: number; c2: number; l: number; fl: number; ta: number[] | null; sa: number;
}
export type Ev = [kind: number, x: number, y: number, a: number, b: number, c: number];
export interface UpdateMsg {
  tick: number; me: MeView; ents: Ent[]; evs: Ev[];
  lb: { id: number; xp: number; tm: number }[] | null; teams: [number, number] | null;
}

export function writeMe(w: Writer, m: MeView): void {
  w.f32(m.x); w.f32(m.y); w.f32(m.vx); w.f32(m.vy); w.u16(m.ack & 0xffff);
  w.u16(m.hp); w.u16(m.mh); w.u32(m.xp); w.u8(m.lv); w.u8(m.pt);
  for (let i = 0; i < 8; i++) w.u8(m.st[i]);
  w.u8(m.c); w.i8(m.c2); w.u8(m.dr);
  let mask = 0;
  for (const s of m.sp) mask |= 1 << s;
  w.u8(mask); w.u8(m.fl);
}

export function writeEntHead(w: Writer, type: number, id: number, x: number, y: number, a: number): void {
  w.u8(type); w.u32(id); w.u16(encPos(x)); w.u16(encPos(y)); w.u16(encAngle(a));
}

export function writeTank(w: Writer, e: TankView, withTurrets: boolean): void {
  writeEntHead(w, T.Tank, e.id, e.x, e.y, e.angle);
  w.u8(clamp(Math.round(e.r * 2), 0, 255)); w.u8(clamp(Math.round((e.hp / e.maxHp) * 100), 0, 100));
  w.u8(e.cls); w.i8(e.cls2); w.u8(e.level); w.u8(e.team); w.u8((e.shield > 0 ? 1 : 0) | (e.stealth ? 2 : 0) | (e.away ? 4 : 0));
  const n = withTurrets ? Math.min(e.ta.length, 16) : 0;
  w.u8(n);
  for (let i = 0; i < n; i++) w.u8(encAngle(e.ta[i]) >> 8);
  w.u8(encAngle(e.spinA) >> 8);
}
export function writeShape(w: Writer, type: number, id: number, x: number, y: number, a: number, hpPct: number): void {
  writeEntHead(w, type, id, x, y, a); w.u8(hpPct);
}
export function writeBullet(w: Writer, type: number, id: number, x: number, y: number, a: number, r: number, owner: number, team: number): void {
  writeEntHead(w, type, id, x, y, a); w.u8(clamp(Math.round(r * 3), 0, 255)); w.u32(owner); w.u8(team);
}
export function writeDrone(w: Writer, id: number, x: number, y: number, a: number, r: number, hpPct: number, owner: number, kind: number, team: number): void {
  writeEntHead(w, T.Drone, id, x, y, a); w.u8(clamp(Math.round(r * 3), 0, 255)); w.u8(hpPct); w.u32(owner); w.u8(kind); w.u8(team);
}
export function writeTurret(w: Writer, id: number, x: number, y: number, a: number, r: number, team: number): void {
  writeEntHead(w, T.Turret, id, x, y, a); w.u8(Math.round(r)); w.u8(team);
}

export function writeEvent(w: Writer, ev: Ev): void {
  w.u8(ev[0]); w.u16(clamp(Math.round(ev[1]), 0, 65535)); w.u16(clamp(Math.round(ev[2]), 0, 65535));
  if (ev[0] === EV_DAMAGE) { w.u16(clamp(ev[3], 0, 65535)); w.u8(ev[4]); }
  else if (ev[0] === EV_EXPLOSION) { w.u8(ev[3]); w.u8(clamp(ev[4], 0, 255)); w.u8(ev[5]); }
}

export function readMe(r: Reader): MeView {
  const m: MeView = { x: r.f32(), y: r.f32(), vx: r.f32(), vy: r.f32(), ack: r.u16(), hp: r.u16(), mh: r.u16(), xp: r.u32(), lv: r.u8(), pt: r.u8(),
    st: [], c: 0, c2: -1, dr: 0, sp: [], fl: 0 };
  for (let i = 0; i < 8; i++) m.st.push(r.u8());
  m.c = r.u8(); m.c2 = r.i8(); m.dr = r.u8();
  const mask = r.u8();
  for (let i = 0; i < 8; i++) if (mask & (1 << i)) m.sp.push(i);
  m.fl = r.u8();
  return m;
}

export function decodeUpdate(buf: ArrayBuffer): UpdateMsg | null {
  const r = new Reader(buf);
  if (r.left < 5 || r.u8() !== MSG_UPDATE) return null;
  const tick = r.u32();
  const me = readMe(r);
  const n = r.u16();
  const ents: Ent[] = [];
  for (let k = 0; k < n; k++) {
    const t = r.u8(), i = r.u32(), x = r.u16() / 4, y = r.u16() / 4, a = decAngle(r.u16());
    const e: Ent = { i, t, x, y, a, r: 0, hp: 100, tm: 0, o: 0, k: 0, c: 0, c2: -1, l: 1, fl: 0, ta: null, sa: 0 };
    if (t === T.Tank) {
      e.r = r.u8() / 2; e.hp = r.u8(); e.c = r.u8(); e.c2 = r.i8(); e.l = r.u8(); e.tm = r.u8(); e.fl = r.u8();
      const nt = r.u8();
      if (nt > 0) { e.ta = []; for (let j = 0; j < nt; j++) e.ta.push(decAngle(r.u8() << 8)); }
      e.sa = decAngle(r.u8() << 8);
    } else if (t === T.Bullet || t === T.Trap || t === T.Missile) {
      e.r = r.u8() / 3; e.o = r.u32(); e.tm = r.u8();
    } else if (t === T.Drone) {
      e.r = r.u8() / 3; e.hp = r.u8(); e.o = r.u32(); e.k = r.u8(); e.tm = r.u8();
    } else if (t === T.Turret) {
      e.r = r.u8(); e.tm = r.u8();
    } else {
      e.hp = r.u8();
    }
    ents.push(e);
  }
  const ne = r.u8();
  const evs: Ev[] = [];
  for (let k = 0; k < ne; k++) {
    const kind = r.u8(), x = r.u16(), y = r.u16();
    if (kind === EV_DAMAGE) evs.push([kind, x, y, r.u16(), r.u8(), 0]);
    else if (kind === EV_EXPLOSION) evs.push([kind, x, y, r.u8(), r.u8(), r.u8()]);
    else evs.push([kind, x, y, 0, 0, 0]);
  }
  const nl = r.u8();
  let lb: UpdateMsg['lb'] = null, teams: UpdateMsg['teams'] = null;
  if (nl !== 255) {
    lb = [];
    for (let k = 0; k < nl; k++) lb.push({ id: r.u32(), xp: r.u32(), tm: r.u8() });
    if (r.u8()) teams = [r.u32(), r.u32()];
  }
  return { tick, me, ents, evs, lb, teams };
}
