import { EV_DAMAGE, EV_EXPLOSION, EV_SPARK, Ev, MeView } from '../shared/proto';
import { Sfx } from './audio';

export interface Particle { x: number; y: number; vx: number; vy: number; rot: number; vr: number; s: number; life: number; max: number; c: string; sq: boolean }
export interface Floater { x: number; y: number; n: number; recv: boolean; life: number; max: number }

export const fx = { particles: [] as Particle[], floaters: [] as Floater[], shake: 0, flash: new Map<number, number>() };

const TEAM_FILL = ['#f14e54', '#00b2e1', '#f14e54'];
const SHAPE_COLORS: Record<number, [string, string]> = {
  2: ['#ffe869', '#bfae4e'], 3: ['#fc7677', '#bd5758'], 4: ['#768dfc', '#5869bd'], 5: ['#768dfc', '#5869bd'], 6: ['#f177dd', '#b85aa5'],
};

export function reset(): void { fx.particles.length = 0; fx.floaters.length = 0; fx.flash.clear(); fx.shake = 0; }

export function burst(kind: number, x: number, y: number, r: number, tm: number): void {
  const c1 = kind === 0 ? TEAM_FILL[tm] ?? '#f14e54' : SHAPE_COLORS[kind]?.[0] ?? '#ffe869';
  const c2 = kind === 0 ? '#999999' : SHAPE_COLORS[kind]?.[1] ?? '#bfae4e';
  const n = Math.min(46, 8 + Math.round(r / 2.5));
  for (let i = 0; i < n && fx.particles.length < 400; i++) {
    const a = Math.random() * Math.PI * 2, sp = 80 + Math.random() * (160 + r), life = 0.45 + Math.random() * 0.55;
    fx.particles.push({ x: x + (Math.random() - 0.5) * r, y: y + (Math.random() - 0.5) * r, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
      rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 12, s: 3 + Math.random() * Math.max(3, r * 0.2), life, max: life, c: Math.random() < 0.7 ? c1 : c2, sq: Math.random() < 0.5 });
  }
}

export function debris(x: number, y: number, type: number): void {
  const col = SHAPE_COLORS[type]?.[0] ?? '#ffe869';
  for (let i = 0; i < 2; i++) {
    const a = Math.random() * Math.PI * 2, sp = 60 + Math.random() * 90;
    fx.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, rot: 0, vr: 6, s: 3 + Math.random() * 3, life: 0.35, max: 0.35, c: col, sq: true });
  }
}

/** Évènements serveur : dégâts flottants, explosions, étincelles de balles qui s'entrechoquent. */
export function onEvent(ev: Ev, me: MeView): void {
  const [kind, x, y, a, b, c] = ev;
  if (kind === EV_DAMAGE) {
    fx.floaters.push({ x, y, n: a, recv: b === 1, life: 0.85, max: 0.85 });
    Sfx.hit(b ? 0.9 : 0.55);
    if (b) fx.shake = Math.max(fx.shake, Math.min(12, a * 0.5));
  } else if (kind === EV_SPARK) {
    for (let i = 0; i < 5 && fx.particles.length < 400; i++) {
      const ang = Math.random() * Math.PI * 2, sp = 60 + Math.random() * 120;
      fx.particles.push({ x, y, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, rot: 0, vr: 8, s: 2 + Math.random() * 3, life: 0.28, max: 0.28, c: Math.random() < 0.5 ? '#ffffff' : '#ffd54a', sq: false });
    }
    const vol = Math.max(0, 1 - Math.hypot(x - me.x, y - me.y) / 900);
    if (vol > 0.05) Sfx.hit(0.22 * vol);
  } else if (kind === EV_EXPLOSION) {
    burst(a, x, y, b, c);
    const dd = Math.hypot(x - me.x, y - me.y), vol = Math.max(0, 1 - dd / 1400);
    if (vol > 0.03) Sfx.boom(vol, Math.min(1, b / 120));
    if (dd < 700) fx.shake = Math.max(fx.shake, (b > 60 ? 14 : 5) * (1 - dd / 700));
  }
}

export function stepEffects(dt: number): void {
  const ps = fx.particles;
  for (let i = ps.length - 1; i >= 0; i--) {
    const p = ps[i];
    p.life -= dt;
    if (p.life <= 0) { ps[i] = ps[ps.length - 1]; ps.pop(); continue; }
    p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.94; p.vy *= 0.94; p.rot += p.vr * dt;
  }
  const fl = fx.floaters;
  for (let i = fl.length - 1; i >= 0; i--) {
    const f = fl[i];
    f.life -= dt;
    if (f.life <= 0) { fl[i] = fl[fl.length - 1]; fl.pop(); continue; }
    f.y -= 55 * dt;
  }
  fx.shake *= Math.pow(0.88, dt * 60);
  if (fx.shake < 0.2) fx.shake = 0;
}
