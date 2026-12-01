import { DT, T, TICK_RATE } from '../shared/consts';
import { classOf } from '../shared/classes';
import { decodeUpdate, encodeInput, Ent, InputMsg, MeView, UpdateMsg, Writer } from '../shared/proto';
import { accelOf, radiusOf, stepMovement, xBounds } from '../shared/stats';
import { RenderEnt, SHAPE_R } from './draw';
import { debris, fx, onEvent, reset as resetFx } from './effects';
import { Sfx } from './audio';
import { G } from './state';

const STEP_MS = 1000 / TICK_RATE;
export const INTERP_DELAY = 80;             // ms de retard d'affichage des AUTRES entités (2-3 snapshots) : le tank du joueur, lui, est prédit

interface Snap { t: number; ents: Map<number, Ent> }
const snaps: Snap[] = [];
let clockOffset: number | null = null;
let knownBullets = new Set<number>();

/** Prédiction locale du déplacement du joueur (même fonction que le serveur : stepMovement). */
export const pred = { x: 0, y: 0, vx: 0, vy: 0, ready: false, errX: 0, errY: 0, seq: 0, pending: [] as { seq: number; keys: number }[] };

/** Rappels vers l'interface (assignés par ui.ts / main.ts). */
export const hooks = {
  onOpen: () => {}, onClose: () => {}, onSpawn: () => {}, onDeath: (_m: { k: string; s: number; l: number }) => {},
  onMe: (_me: MeView, _prev: MeView | null) => {}, onLeaderboard: (_lb: NonNullable<UpdateMsg['lb']>, _teams: UpdateMsg['teams']) => {},
  onHs: (_m: any) => {}, onError: (_msg: string) => {},
};

let ws: WebSocket | null = null;
const inputW = new Writer(16);
let bytesWindow = 0, windowStart = performance.now();

export function send(obj: unknown): void {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}
export const isOpen = (): boolean => !!ws && ws.readyState === WebSocket.OPEN;

export function connect(): void {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  ws = new WebSocket(`${proto}://${location.host || 'localhost:8080'}`);
  ws.binaryType = 'arraybuffer';
  ws.onopen = () => hooks.onOpen();
  ws.onclose = () => { G.playing = false; pred.ready = false; hooks.onClose(); setTimeout(connect, 2000); };
  ws.onmessage = (ev) => {
    if (typeof ev.data !== 'string') { onUpdate(ev.data as ArrayBuffer); return; }
    let m: any;
    try { m = JSON.parse(ev.data); } catch { return; }
    switch (m.t) {
      case 'sp': onSpawn(m); break;
      case 'd': G.playing = false; pred.ready = false; hooks.onDeath(m); break;
      case 'nms': for (const [id, n, tm] of m.l as [number, string, number][]) G.names.set(id, { n, tm }); break;
      case 'lv': G.names.delete(m.i); break;
      case 'hs': hooks.onHs(m); break;
      case 'err': hooks.onError(String(m.m)); break;
    }
  };
}

function onSpawn(m: { id: number; w: number; md: 'ffa' | 'teams'; tm: number; bs: number[][] }): void {
  G.myId = m.id; G.world = m.w; G.mode = m.md; G.myTeam = m.tm; G.bases = m.bs || [];
  G.names.clear(); G.me = null; G.autospin = false; G.autofire = false; G.scale = 0; G.playing = true;
  snaps.length = 0; clockOffset = null; knownBullets = new Set(); pool.clear();
  pred.ready = false; pred.pending.length = 0; pred.errX = pred.errY = 0;
  resetFx();
  hooks.onSpawn();
}

// ---------------------------------------------------------------- prédiction
function moveParams(me: MeView): { accel: number; r: number; minX: number; maxX: number } {
  const cls = classOf(me.c, me.c2), r = radiusOf(me.lv, cls);
  const [minX, maxX] = xBounds(G.mode === 'teams', G.myTeam, r);
  return { accel: accelOf(me.st[7], cls), r, minX, maxX };
}

/** Un pas d'entrée : envoie au serveur ET applique localement (le tank réagit sans attendre le réseau). */
export function sendInput(i: Omit<InputMsg, 'seq'>): void {
  const seq = (pred.seq = (pred.seq + 1) & 0xffff);
  if (isOpen()) ws!.send(encodeInput(inputW, { ...i, seq }));
  if (!G.me || !pred.ready) return;
  const p = moveParams(G.me);
  stepMovement(pred, i.keys, p.accel, p.r, p.minX, p.maxX);
  pred.pending.push({ seq, keys: i.keys });
  if (pred.pending.length > 40) pred.pending.shift();
}

const seqAfter = (a: number, ack: number) => { const d = (a - ack) & 0xffff; return d > 0 && d < 0x8000; };

function reconcile(me: MeView): void {
  if (!pred.ready) { pred.x = me.x; pred.y = me.y; pred.vx = me.vx; pred.vy = me.vy; pred.ready = true; return; }
  const ox = pred.x, oy = pred.y;
  pred.pending = pred.pending.filter((p) => seqAfter(p.seq, me.ack));
  pred.x = me.x; pred.y = me.y; pred.vx = me.vx; pred.vy = me.vy;
  const p = moveParams(me);
  for (const inp of pred.pending) stepMovement(pred, inp.keys, p.accel, p.r, p.minX, p.maxX);   // on rejoue ce que le serveur n'a pas encore vu
  const dx = ox - pred.x, dy = oy - pred.y;
  if (dx * dx + dy * dy > 300 * 300) { pred.errX = pred.errY = 0; }          // grosse erreur (téléportation, poussée) : on recale net
  else { pred.errX += dx; pred.errY += dy; }                                  // petite erreur : lissée sur quelques frames
}

/** Lisse la correction visuelle (à appeler à chaque frame). */
export function smoothError(dt: number): void {
  const k = Math.pow(0.001, dt);                // ~100 ms pour absorber 99 % de l'erreur
  pred.errX *= k; pred.errY *= k;
}

// ---------------------------------------------------------------- réception des snapshots
function onUpdate(buf: ArrayBuffer): void {
  const u = decodeUpdate(buf);
  if (!u || !G.playing) return;
  const now = performance.now();
  bytesWindow += buf.byteLength;
  if (now - windowStart > 1000) { G.kbps = bytesWindow / 1024 / ((now - windowStart) / 1000); bytesWindow = 0; windowStart = now; }

  const ents = new Map<number, Ent>();
  for (const e of u.ents) {
    if (e.t >= T.Square && e.t <= T.Crasher) e.r = SHAPE_R[e.t];
    ents.set(e.i, e);
  }
  const d = now - u.tick * STEP_MS;
  clockOffset = clockOffset === null || d < clockOffset ? d : clockOffset + (d - clockOffset) * 0.01;

  // effets déduits des différences : sons de tir, flash des cibles touchées, débris
  const prev = snaps.length ? snaps[snaps.length - 1].ents : null;
  const me = u.me, mcls = classOf(me.c, me.c2);
  const bulletIds = new Set<number>();
  let others = 0;
  for (const e of u.ents) {
    if (e.t === T.Bullet || e.t === T.Missile) {
      bulletIds.add(e.i);
      if (!knownBullets.has(e.i)) {
        if (e.o === G.myId) { Sfx.shoot(1, mcls.shk > 0.3); fx.shake = Math.max(fx.shake, mcls.shk * 10); }
        else if (others < 3) { const vol = 1 - Math.hypot(e.x - me.x, e.y - me.y) / 1500; if (vol > 0.05) { others++; Sfx.shoot(vol * 0.5, false); } }
      }
    } else if (prev && (e.t === T.Tank || (e.t >= T.Square && e.t <= T.Crasher))) {
      const p = prev.get(e.i);
      if (p && e.hp < p.hp) {
        fx.flash.set(e.i, now + 110);
        if (e.t !== T.Tank && fx.particles.length < 260) debris(e.x, e.y, e.t);
      }
    }
  }
  knownBullets = bulletIds;
  if (fx.flash.size > 300) for (const [k, v] of fx.flash) if (v < now) fx.flash.delete(k);
  for (const ev of u.evs) onEvent(ev, me);

  snaps.push({ t: u.tick * STEP_MS, ents });
  if (snaps.length > 12) snaps.shift();

  const pm = G.me;
  G.me = me;
  reconcile(me);
  hooks.onMe(me, pm);
  if (u.lb) hooks.onLeaderboard(u.lb, u.teams);
}

// ---------------------------------------------------------------- interpolation des autres entités (sans allocation par frame)
const pool = new Map<number, RenderEnt>();
const out: RenderEnt[] = [];
let sweep = 0;

const lerpAngle = (a0: number, a1: number, k: number) => {
  const d = ((((a1 - a0 + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI;
  return a0 + d * k;
};

function fill(o: RenderEnt, e: Ent): void {
  o.i = e.i; o.t = e.t; o.x = e.x; o.y = e.y; o.a = e.a; o.r = e.r; o.hp = e.hp; o.tm = e.tm; o.o = e.o; o.k = e.k;
  o.c = e.c; o.c2 = e.c2; o.l = e.l; o.fl = e.fl; o.ta = e.ta; o.sa = e.sa; o.sp = 0; o.vx = 0; o.vy = 0;
}

/** Entités à l'instant serveur `rt` (entre les deux snapshots qui l'encadrent). Le tableau retourné est réutilisé. */
export function sample(now: number): RenderEnt[] | null {
  const n = snaps.length;
  if (!n || clockOffset === null) return null;
  const rt = now - clockOffset - INTERP_DELAY;
  out.length = 0;
  let a: Snap, b: Snap, k: number;
  if (rt <= snaps[0].t) { a = b = snaps[0]; k = 1; }
  else if (rt >= snaps[n - 1].t) { a = b = snaps[n - 1]; k = 1; }
  else {
    let i = n - 2;
    while (i > 0 && snaps[i].t > rt) i--;
    a = snaps[i]; b = snaps[i + 1];
    k = (rt - a.t) / (b.t - a.t);
  }
  const dtS = Math.max(0.001, (b.t - a.t) / 1000);
  for (const [id, e1] of b.ents) {
    let o = pool.get(id);
    if (!o) { o = { } as RenderEnt; pool.set(id, o); }
    fill(o, e1);
    const e0 = a === b ? undefined : a.ents.get(id);
    if (e0) {
      o.x = e0.x + (e1.x - e0.x) * k; o.y = e0.y + (e1.y - e0.y) * k;
      o.a = lerpAngle(e0.a, e1.a, k);
      if (e1.t === T.Tank) {
        o.vx = (e1.x - e0.x) / dtS; o.vy = (e1.y - e0.y) / dtS; o.sp = Math.hypot(o.vx, o.vy);
        if (e1.ta && e0.ta) o.ta = e1.ta.map((v, j) => lerpAngle(e0.ta![j] ?? v, v, k));
        o.sa = lerpAngle(e0.sa, e1.sa, k);
      }
    }
    out.push(o);
  }
  if (++sweep % 120 === 0) for (const id of pool.keys()) if (!b.ents.has(id)) pool.delete(id);   // purge des entités disparues
  return out;
}
export const FIXED_DT = DT;
