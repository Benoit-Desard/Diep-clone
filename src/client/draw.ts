import { T } from '../shared/consts';
import { ClassDef, classOf } from '../shared/classes';
import type { Barrel } from '../shared/classes';
import type { Ent } from '../shared/proto';
import { fx } from './effects';
import { G } from './state';

export interface RenderEnt extends Ent { sp: number; vx: number; vy: number }
export interface Pal { fill: string; stroke: string }

export const BLUE: Pal = { fill: '#00b2e1', stroke: '#0085a8' };
export const RED: Pal = { fill: '#f14e54', stroke: '#b43a3f' };
const TEAM: Record<number, Pal> = { 1: BLUE, 2: RED };
const GREY: Pal = { fill: '#999999', stroke: '#727272' };
const DARK: Pal = { fill: '#555555', stroke: '#333333' };
const SHAPE_STYLE: Record<number, { sides: number; k: number; fill: string; stroke: string }> = {
  2: { sides: 4, k: 1.2, fill: '#ffe869', stroke: '#bfae4e' },
  3: { sides: 3, k: 1.1, fill: '#fc7677', stroke: '#bd5758' },
  4: { sides: 5, k: 1.05, fill: '#768dfc', stroke: '#5869bd' },
  5: { sides: 5, k: 1.05, fill: '#768dfc', stroke: '#5869bd' },
  6: { sides: 3, k: 1.15, fill: '#f177dd', stroke: '#b85aa5' },
};
export const SHAPE_R: Record<number, number> = { 2: 24, 3: 26, 4: 44, 5: 135, 6: 16 };   // rayons des polygones (non envoyés)
const FONT = 'Ubuntu, "Segoe UI", sans-serif';
const GRID_STEP = 50;

type Ctx = CanvasRenderingContext2D;

// ---------------------------------------------------------------- tanks et canons
function polyStar(c: Ctx, n: number, outer: number, inner: number, rot: number, col: Pal): void {
  c.beginPath();
  const pts = inner === outer ? n : n * 2;
  for (let i = 0; i < pts; i++) {
    const rad = inner === outer ? outer : i % 2 === 0 ? outer : inner, ang = rot + (i * 2 * Math.PI) / pts;
    const px = Math.cos(ang) * rad, py = Math.sin(ang) * rad;
    if (i === 0) c.moveTo(px, py); else c.lineTo(px, py);
  }
  c.closePath();
  c.fillStyle = col.fill; c.strokeStyle = col.stroke; c.fill(); c.stroke();
}

function paintBarrel(c: Ctx, r: number, b: Barrel): void {
  c.save();
  c.rotate(b.a);
  const hw = (b.w * r) / 2, L = b.l * r, off = b.o * r;
  c.fillStyle = GREY.fill; c.strokeStyle = GREY.stroke;
  c.beginPath();
  if (b.k === 't') {                       // piégeur : col fin puis tête en entonnoir
    const s = L * 0.55, nk = hw * 0.6, hd = hw * 1.15;
    c.moveTo(0, off - nk); c.lineTo(s, off - nk); c.lineTo(L, off - hd);
    c.lineTo(L, off + hd); c.lineTo(s, off + nk); c.lineTo(0, off + nk);
  } else if (b.k === 'm' || b.k === 'f') { // missiles : large à la base, affiné vers le bout
    c.moveTo(0, off - hw * 1.1); c.lineTo(L, off - hw * 0.65); c.lineTo(L, off + hw * 0.65); c.lineTo(0, off + hw * 1.1);
  } else {                                 // canon droit ou évasé (fl)
    const t = hw + b.fl * r;
    c.moveTo(0, off - hw); c.lineTo(L, off - t); c.lineTo(L, off + t); c.lineTo(0, off + hw);
  }
  c.closePath(); c.fill(); c.stroke();
  c.restore();
}

function paintAuto(c: Ctx, r: number, b: Barrel, ta: number, sa: number): void {
  const ang = b.an + (b.ro ? sa : 0);
  c.save();
  c.translate(Math.cos(ang) * b.ra * r, Math.sin(ang) * b.ra * r);
  c.rotate(ta);
  c.fillStyle = GREY.fill; c.strokeStyle = GREY.stroke;
  c.fillRect(0, -b.w * r * 0.5, b.l * r, b.w * r);
  c.strokeRect(0, -b.w * r * 0.5, b.l * r, b.w * r);
  c.beginPath(); c.arc(0, 0, r * 0.42, 0, Math.PI * 2); c.fill(); c.stroke();
  c.restore();
}

function thrusters(c: Ctx, r: number, o: TankOpts): void {
  const k = Math.min(1, ((o.sp ?? 0) - 40) / 260);
  c.save();
  c.rotate(Math.atan2(o.vy ?? 0, o.vx ?? 0) + Math.PI);   // à l'opposé du déplacement
  for (const side of [-0.5, 0.5]) {
    const len = r * (0.7 + 1.4 * k) * (0.85 + Math.random() * 0.3);
    for (const [w, col] of [[0.32, '#ff9f1c'], [0.16, '#fff3b0']] as const) {
      c.beginPath();
      c.moveTo(r * 0.7, side * r - w * r);
      c.lineTo(r * 0.7 + len * (w > 0.2 ? 1 : 0.65), side * r);
      c.lineTo(r * 0.7, side * r + w * r);
      c.closePath(); c.fillStyle = col; c.fill();
    }
  }
  c.restore();
}

export interface TankOpts { alpha?: number; flash?: boolean; t?: number; sp?: number; vx?: number; vy?: number; ta?: number[] | null; sa?: number }

/** Tank complet (canons, corps spécial, tourelles) : sert au jeu comme aux icônes de l'arbre d'évolution. */
export function paintTank(c: Ctx, x: number, y: number, r: number, a: number, cls: ClassDef, pal: Pal, o: TankOpts): void {
  c.save();
  c.translate(x, y);
  if (o.alpha !== undefined) c.globalAlpha *= o.alpha;
  c.lineJoin = 'round';
  c.lineWidth = Math.max(1.5, r * 0.12);
  if (cls.th && (o.sp ?? 0) > 50) thrusters(c, r, o);
  c.save();
  c.rotate(a);
  for (const b of cls.bar) if (b.k !== 'a') paintBarrel(c, r, b);
  c.restore();
    const t = o.t ?? 0;
  if (cls.body === 1) polyStar(c, 6, r * 1.14, r * 1.14, t * 0.0015, DARK);         // Smasher : hexagone à peine plus grand que le corps
  else if (cls.body === 2) polyStar(c, 12, r * 1.5, r * 1.06, t * 0.0025, DARK);    // Spike : 12 pointes
  else if (cls.body === 3) polyStar(c, 14, r * 1.2, r * 1.07, t * 0.0012, DARK);    // Landmine : couronne dentée
  if (cls.body === 4) {                                                             // Factory / Necromancer : corps carré
    c.save(); c.rotate(a);
    c.beginPath(); c.rect(-r, -r, 2 * r, 2 * r);
    c.fillStyle = pal.fill; c.strokeStyle = pal.stroke; c.fill(); c.stroke();
    if (o.flash) { c.fillStyle = 'rgba(255,255,255,0.55)'; c.fill(); }
    c.restore();
  } else {
    c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2);
    c.fillStyle = pal.fill; c.strokeStyle = pal.stroke; c.fill(); c.stroke();
    if (o.flash) { c.fillStyle = 'rgba(255,255,255,0.55)'; c.fill(); }
  }
  cls.bar.forEach((b, i) => {
    if (b.k === 'a') paintAuto(c, r, b, o.ta?.[i] ?? (b.an + (b.ro ? (o.sa ?? 0) : 0)), o.sa ?? 0);   // par défaut : vers l'extérieur
  });
  c.restore();
}

// ---------------------------------------------------------------- monde
const palOf = (e: Ent): Pal => (G.mode === 'teams' && e.tm ? TEAM[e.tm] ?? RED : e.i === G.myId || e.o === G.myId ? BLUE : RED);

function poly(c: Ctx, x: number, y: number, r: number, a: number, sides: number): void {
  c.beginPath();
  for (let i = 0; i < sides; i++) {
    const ang = a + (i * 2 * Math.PI) / sides, px = x + Math.cos(ang) * r, py = y + Math.sin(ang) * r;
    if (i === 0) c.moveTo(px, py); else c.lineTo(px, py);
  }
  c.closePath();
}

function rrect(c: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  if (c.roundRect) c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h);
}

function hpBar(c: Ctx, x: number, y: number, w: number, pct: number): void {
  c.fillStyle = 'rgba(40, 40, 40, 0.75)'; c.beginPath(); rrect(c, x - w / 2 - 2, y - 2, w + 4, 10, 5); c.fill();
  c.fillStyle = '#85e37d'; c.beginPath(); rrect(c, x - w / 2, y, Math.max(0, (w * pct) / 100), 6, 3); c.fill();
}

function drawShape(c: Ctx, s: RenderEnt, now: number): void {
  const st = SHAPE_STYLE[s.t];
  if (!st) return;
  const R = s.r * st.k;
  if (s.t === T.Alpha) {                                // halo pulsé
    c.beginPath(); c.arc(s.x, s.y, R * (1.18 + 0.04 * Math.sin(now * 0.003)), 0, Math.PI * 2);
    c.lineWidth = 10; c.strokeStyle = 'rgba(118,141,252,0.22)'; c.stroke();
  }
  poly(c, s.x, s.y, R, s.a, st.sides);
  c.fillStyle = st.fill; c.strokeStyle = st.stroke; c.lineWidth = s.t === T.Alpha ? 8 : 4; c.lineJoin = 'round';
  c.fill(); c.stroke();
  if ((fx.flash.get(s.i) ?? 0) > now) { c.fillStyle = 'rgba(255,255,255,0.5)'; c.fill(); }
  if (s.hp < 100) hpBar(c, s.x, s.y + R + 12, s.t === T.Alpha ? 260 : s.r * 1.4, s.hp);
  if (s.t === T.Alpha) {
    c.font = `bold 22px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'bottom';
    c.fillStyle = 'rgba(40,40,60,0.55)'; c.fillText('Alpha Pentagone', s.x, s.y - R - 14);
  }
}

function drawBullet(c: Ctx, b: RenderEnt): void {
  const p = palOf(b);
  if (b.t === T.Missile) {                              // missile / feu d'artifice : traînée de flamme
    c.save(); c.translate(b.x, b.y); c.rotate(b.a);
    c.beginPath(); c.moveTo(-b.r * 0.6, -b.r * 0.7); c.lineTo(-b.r * (2.4 + Math.random() * 0.8), 0); c.lineTo(-b.r * 0.6, b.r * 0.7);
    c.fillStyle = '#ffb142'; c.fill(); c.restore();
  }
  c.beginPath(); c.arc(b.x, b.y, b.r, 0, Math.PI * 2);
  c.fillStyle = p.fill; c.strokeStyle = p.stroke; c.lineWidth = 3; c.fill(); c.stroke();
}

function drawTrap(c: Ctx, t: RenderEnt): void {
  const p = palOf(t);
  poly(c, t.x, t.y, t.r * 1.35, t.a, 3);
  c.fillStyle = p.fill; c.globalAlpha = 0.75; c.fill(); c.globalAlpha = 1;
  c.strokeStyle = p.stroke; c.lineWidth = 3.5; c.lineJoin = 'round'; c.stroke();
}

/** Drones : triangles (0), carrés (1), mini-tanks (2), partisans (3). */
function drawDrone(c: Ctx, d: RenderEnt): void {
  const p = palOf(d);
  c.fillStyle = p.fill; c.strokeStyle = p.stroke; c.lineWidth = 3; c.lineJoin = 'round';
  if (d.k === 1) poly(c, d.x, d.y, d.r * 1.3, d.a + Math.PI / 4, 4);
  else if (d.k === 2) {
    c.save(); c.translate(d.x, d.y); c.rotate(d.a);
    c.fillStyle = GREY.fill; c.strokeStyle = GREY.stroke;
    c.fillRect(0, -d.r * 0.3, d.r * 1.4, d.r * 0.6); c.strokeRect(0, -d.r * 0.3, d.r * 1.4, d.r * 0.6);
    c.restore();
    c.fillStyle = p.fill; c.strokeStyle = p.stroke;
    c.beginPath(); c.arc(d.x, d.y, d.r, 0, Math.PI * 2);
  } else poly(c, d.x, d.y, d.r * (d.k === 3 ? 1.4 : 1.35), d.a, 3);
  c.fill(); c.stroke();
}

function drawTurret(c: Ctx, t: RenderEnt): void {
  const p = TEAM[t.tm] ?? RED;
  c.save(); c.translate(t.x, t.y); c.rotate(t.a);
  c.fillStyle = GREY.fill; c.strokeStyle = GREY.stroke; c.lineWidth = 4;
  c.fillRect(0, -t.r * 0.32, t.r * 1.45, t.r * 0.64); c.strokeRect(0, -t.r * 0.32, t.r * 1.45, t.r * 0.64);
  c.restore();
  c.beginPath(); c.arc(t.x, t.y, t.r, 0, Math.PI * 2);
  c.fillStyle = '#7b7b84'; c.strokeStyle = p.stroke; c.lineWidth = 6; c.fill(); c.stroke();
  c.beginPath(); c.arc(t.x, t.y, t.r * 0.55, 0, Math.PI * 2); c.fillStyle = p.fill; c.fill();
}

function drawTank(c: Ctx, t: RenderEnt, now: number): void {
  const cls = classOf(t.c, t.c2), pal = palOf(t);
  let alpha: number | undefined;
  if (t.fl & 1) alpha = 0.55 + 0.25 * Math.sin(now * 0.02);   // protection d'apparition clignotante
  if (t.fl & 2) alpha = 0.3;                                  // furtivité (visible de soi-même seulement)
  paintTank(c, t.x, t.y, t.r, t.a, cls, pal, { flash: (fx.flash.get(t.i) ?? 0) > now, t: now, alpha, sp: t.sp, vx: t.vx, vy: t.vy, ta: t.ta, sa: t.sa });
  if (t.fl & 4) {                                             // joueur absent (fenêtre inactive) : bulle d'invulnérabilité
    c.beginPath(); c.arc(t.x, t.y, t.r * 1.5 + Math.sin(now * 0.006) * 2, 0, Math.PI * 2);
    c.fillStyle = 'rgba(120,230,255,0.16)'; c.fill();
    c.lineWidth = 4; c.strokeStyle = 'rgba(120,230,255,0.85)'; c.stroke();
  }
  const name = G.names.get(t.i)?.n, k = cls.body === 4 ? 1.3 : cls.body ? 1.5 : 1;
  if (name) {
    c.font = `bold 18px ${FONT}`; c.textAlign = 'center'; c.textBaseline = 'bottom';
    c.lineWidth = 4; c.strokeStyle = 'rgba(0,0,0,0.55)'; c.strokeText(name, t.x, t.y - t.r * k - 10);
    c.fillStyle = '#fff'; c.fillText(name, t.x, t.y - t.r * k - 10);
  }
  if (t.hp < 100) hpBar(c, t.x, t.y + t.r * k + 12, t.r * 1.6, t.hp);
}

function drawGrid(c: Ctx, camX: number, camY: number, vw: number, vh: number): void {
  const x0 = Math.max(0, Math.floor((camX - vw / 2) / GRID_STEP) * GRID_STEP), x1 = Math.min(G.world, Math.ceil((camX + vw / 2) / GRID_STEP) * GRID_STEP);
  const y0 = Math.max(0, Math.floor((camY - vh / 2) / GRID_STEP) * GRID_STEP), y1 = Math.min(G.world, Math.ceil((camY + vh / 2) / GRID_STEP) * GRID_STEP);
  c.beginPath();
  for (let x = x0; x <= x1; x += GRID_STEP) { c.moveTo(x, y0); c.lineTo(x, y1); }
  for (let y = y0; y <= y1; y += GRID_STEP) { c.moveTo(x0, y); c.lineTo(x1, y); }
  c.lineWidth = 1; c.strokeStyle = 'rgba(0,0,0,0.1)'; c.stroke();
}

export function drawMinimap(mctx: Ctx, w: number, tanks: RenderEnt[], camX: number, camY: number, vw: number, vh: number): void {
  const k = w / G.world;
  mctx.clearRect(0, 0, w, w);
  mctx.fillStyle = 'rgba(205,205,205,0.85)'; mctx.fillRect(0, 0, w, w);
  for (const b of G.bases) { mctx.fillStyle = b[4] === 1 ? 'rgba(0,178,225,0.3)' : 'rgba(241,78,84,0.3)'; mctx.fillRect(b[0] * k, b[1] * k, (b[2] - b[0]) * k, (b[3] - b[1]) * k); }
  mctx.fillStyle = 'rgba(118,141,252,0.6)'; mctx.beginPath(); mctx.arc(w / 2, w / 2, 4, 0, Math.PI * 2); mctx.fill();
  mctx.strokeStyle = 'rgba(0,0,0,0.35)'; mctx.strokeRect((camX - vw / 2) * k, (camY - vh / 2) * k, vw * k, vh * k);
  for (const t of tanks) {
    if (t.t !== T.Tank || t.i === G.myId) continue;
    mctx.fillStyle = (G.mode === 'teams' && t.tm === 1 ? BLUE : RED).fill;
    mctx.beginPath(); mctx.arc(t.x * k, t.y * k, 2.5, 0, Math.PI * 2); mctx.fill();
  }
  mctx.fillStyle = BLUE.fill; mctx.beginPath(); mctx.arc(camX * k, camY * k, 3.5, 0, Math.PI * 2); mctx.fill();
}

/** Dessine toute la scène. `me` est le tank du joueur (position prédite), `cam` le centre de la caméra. */
export function renderScene(c: Ctx, ents: RenderEnt[], me: RenderEnt | null, cam: { x: number; y: number }, now: number, vw: number, vh: number): void {
  c.setTransform(G.dpr, 0, 0, G.dpr, 0, 0);
  c.fillStyle = '#b9b9b9'; c.fillRect(0, 0, G.W, G.H);                 // zone hors arène
  c.save();
  if (fx.shake > 0) c.translate((Math.random() - 0.5) * fx.shake, (Math.random() - 0.5) * fx.shake);
  c.translate(G.W / 2, G.H / 2); c.scale(G.scale, G.scale); c.translate(-cam.x, -cam.y);
  c.fillStyle = '#cdcdcd'; c.fillRect(0, 0, G.world, G.world);
  for (const b of G.bases) { c.fillStyle = b[4] === 1 ? 'rgba(0,178,225,0.18)' : 'rgba(241,78,84,0.18)'; c.fillRect(b[0], b[1], b[2] - b[0], b[3] - b[1]); }
  drawGrid(c, cam.x, cam.y, vw, vh);

  // passes par type (peu d'allocations : on filtre le même tableau plusieurs fois)
  for (const e of ents) if (e.t === T.Trap) drawTrap(c, e);
  for (const e of ents) if (e.t >= T.Square && e.t <= T.Crasher && e.t === T.Alpha) drawShape(c, e, now);   // l'Alpha d'abord (dessous)
  for (const e of ents) if (e.t >= T.Square && e.t <= T.Crasher && e.t !== T.Alpha) drawShape(c, e, now);
  for (const e of ents) if (e.t === T.Bullet || e.t === T.Missile) drawBullet(c, e);
  for (const e of ents) if (e.t === T.Drone) drawDrone(c, e);
  for (const e of ents) if (e.t === T.Turret) drawTurret(c, e);
  for (const e of ents) if (e.t === T.Tank && e !== me) drawTank(c, e, now);
  if (me) drawTank(c, me, now);

  for (const p of fx.particles) {                                      // débris colorés
    c.globalAlpha = Math.max(0, p.life / p.max); c.fillStyle = p.c;
    c.save(); c.translate(p.x, p.y); c.rotate(p.rot);
    if (p.sq) c.fillRect(-p.s / 2, -p.s / 2, p.s, p.s); else { c.beginPath(); c.arc(0, 0, p.s / 2, 0, Math.PI * 2); c.fill(); }
    c.restore();
  }
  c.globalAlpha = 1;
  c.textAlign = 'center'; c.textBaseline = 'middle';
  for (const f of fx.floaters) {                                       // chiffres de dégâts flottants
    c.globalAlpha = Math.min(1, (f.life / f.max) * 1.6);
    c.font = `bold ${Math.round(15 + Math.min(14, f.n * 0.5))}px ${FONT}`;
    c.lineWidth = 4; c.strokeStyle = 'rgba(0,0,0,0.6)'; c.strokeText(String(f.n), f.x, f.y);
    c.fillStyle = f.recv ? '#ff6b6b' : '#fff7b0'; c.fillText(String(f.n), f.x, f.y);
  }
  c.globalAlpha = 1;
  c.restore();
}
