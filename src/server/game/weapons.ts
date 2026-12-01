import { DT } from '../../shared/consts';
import { Barrel, ClassDef } from '../../shared/classes';
import { reloadBase } from '../../shared/stats';
import { Body, Bullet, Drone, Player, Shape } from './entities';
import type { World } from './world';

/** Canons, tourelles automatiques et drones d'un joueur (appelé une fois par tick et par joueur vivant). */
export function updateBarrels(w: World, p: Player): void {
  const cls = p.def;
  const base = reloadBase(p.stats[6], cls);
  const lmb = p.fire, rmb = p.rmb, pressed = lmb || rmb;
  const restage = pressed && !p.wasFiring;
  p.wasFiring = pressed;
  if (pressed) p.shield = 0;                     // tirer annule la protection d'apparition

  for (let i = 0; i < cls.bar.length; i++) {
    const bar = cls.bar[i];
    const k = bar.k;
    if (k === 'n') continue;
    const rel = Math.max(DT * 1.02, base * bar.rl);   // au plus un tir par tick et par canon
    if (k === 'a') { updateAutoTurret(w, p, bar, i, rel); continue; }

    p.bcd[i] -= DT;
    if (p.bcd[i] < -DT) p.bcd[i] = -DT;
    if (restage && bar.d > 0 && p.bcd[i] <= 0) p.bcd[i] = bar.d * rel;   // décalage entre canons (alternance)
    if (p.bcd[i] > 0) continue;

    if (k === 'd') {                              // spawner : produit des drones en continu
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

/** Tourelle auto : suit la cible la plus proche (ou le curseur / l'opposé selon les clics). */
function updateAutoTurret(w: World, p: Player, bar: Barrel, i: number, rel: number): void {
  const mAng = bar.an + (bar.ro ? p.spinA : 0);
  const mx = p.x + Math.cos(mAng) * bar.ra * p.r, my = p.y + Math.sin(mAng) * bar.ra * p.r;

  let tg = p.tt[i] ?? null;
  if ((w.tickNo + i) % 3 === 0 || !w.validTarget(tg)) { tg = w.findTarget(p, mx, my, bar.rg); p.tt[i] = tg; }

  const cur0 = p.ta[i] ?? p.angle;
  let want = cur0, shoot = false;
  if (p.rmb) want = p.angle + Math.PI;           // clic droit : tourelles dos au curseur
  else if (p.fire) {
    const cx = p.x + Math.cos(p.angle) * p.dist, cy = p.y + Math.sin(p.angle) * p.dist;
    want = Math.atan2(cy - my, cx - mx);         // clic gauche : tourelles vers le curseur
    shoot = true;
  } else if (tg) { want = Math.atan2(tg.y - my, tg.x - mx); shoot = true; }
  const diff = ((want - cur0 + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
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

/** Crée le(s) projectile(s) d'un canon à la position/angle donnés. */
function fireFrom(w: World, p: Player, cls: ClassDef, bar: Barrel, x: number, y: number, ang: number, recoil: boolean): void {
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
    if (k === 't') { kind = 1; pen = (6 + 2.5 * s[4]) * cls.pn * bar.pn; life = 12 * cls.lf * bar.lf; }   // piège : freine puis reste
    else if (k === 'm') { kind = 2; vmax = spd * 1.3; spd *= 0.5; }                                       // missile : accélère
    else if (k === 'f') kind = 3;                                                                          // feu d'artifice

    const b = new Bullet(w.nextId++, p.id, p.team, kind, x, y, Math.cos(a) * spd, Math.sin(a) * spd, r, dmg, pen, life);
    b.vmax = vmax;
    b.hp = 2 * pen * cls.bh * bar.bh;           // robustesse propre à la classe et au canon
    if (kind === 1) { b.a = a; b.spin = (Math.random() - 0.5) * 2; }
    w.bullets.set(b.id, b);
    if (recoil && j === 0) {
      const rc = cls.rc * bar.rc;
      p.vx -= Math.cos(ang) * rc;
      p.vy -= Math.sin(ang) * rc;
    }
  }
}

// ------------------------------------------------------------------ drones
function spawnDrone(w: World, p: Player, cls: ClassDef, bar: Barrel): void {
  const s = p.stats, ang = p.angle + bar.a, len = p.r * bar.l, kind = bar.dk;
  let r: number, hp: number, dmg: number, spd: number, ttl = 0;
  switch (kind) {
    case 2: r = p.r * 0.55; hp = 25 + 8 * s[4]; dmg = 0.4 + 0.1 * s[5]; spd = 190 + 25 * s[3]; break;                 // mini-tank
    case 3: r = p.r * 0.28; hp = 4; dmg = 0.2 + 0.05 * s[5]; spd = 330; ttl = 120; break;                           // partisan : vie courte
    default: r = p.r * 0.42; hp = 10 + 5 * s[4]; dmg = 0.25 + 0.1 * s[5]; spd = 210 + 32 * s[3];
  }
  dmg *= cls.dm * bar.dm;
  spd *= cls.sp * bar.sp;
  const d = new Drone(w.nextId++, p.id, p.team, p.x + Math.cos(ang) * len, p.y + Math.sin(ang) * len, Math.cos(ang) * 260, Math.sin(ang) * 260, r, hp, hp, dmg, spd);
  d.kind = kind; d.au = bar.au === 1; d.ttl = ttl; d.a = ang; d.orb = Math.random() * 2 * Math.PI;
  w.drones.set(d.id, d);
  p.drones++;
}

export function updateDrones(w: World): void {
  const t = w.tickNo, lim = w.size;
  for (const [id, d] of w.drones) {
    const o = w.byId.get(d.owner);
    if (!o || !o.alive) { w.drones.delete(id); continue; }
    if (d.ttl > 0 && --d.ttl <= 0) { d.hp = 0; continue; }          // expire : retiré dans resolveDeaths
    const cx = o.x + Math.cos(o.angle) * o.dist, cy = o.y + Math.sin(o.angle) * o.dist;
    const retarget = (d.id + t) % 4 === 0 || !w.validTarget(d.tg);
    let tx: number, ty: number;

    if (!d.au && o.rmb) {                                           // clic droit : fuir le curseur
      const dx = o.x - cx, dy = o.y - cy, l = Math.max(1, Math.hypot(dx, dy));
      tx = o.x + (dx / l) * 240; ty = o.y + (dy / l) * 240; d.tg = null;
    } else if (!d.au && o.fire) {                                   // clic gauche : converger / attaquer près du curseur
      if (retarget) d.tg = w.findTarget(d, cx, cy, 320);
      tx = d.tg ? d.tg.x : cx; ty = d.tg ? d.tg.y : cy;
    } else {                                                        // par défaut : entourer le tank, attaquer à proximité
      if (retarget) d.tg = w.findTarget(d, o.x, o.y, 380);
      if (d.tg) { tx = d.tg.x; ty = d.tg.y; }
      else {
        const ang = d.orb + t * 0.04, rad = 90 + (d.id % 3) * 24;
        tx = o.x + Math.cos(ang) * rad; ty = o.y + Math.sin(ang) * rad;
      }
    }
    const dx = tx - d.x, dy = ty - d.y, dist = Math.hypot(dx, dy);
    let wx = 0, wy = 0;
    if (dist > 1) { const sp = Math.min(d.speed, dist * 4); wx = (dx / dist) * sp; wy = (dy / dist) * sp; }
    const k = Math.min(1, 5 * DT);
    d.vx += (wx - d.vx) * k; d.vy += (wy - d.vy) * k;
    d.x = Math.min(lim, Math.max(0, d.x + d.vx * DT));
    d.y = Math.min(lim, Math.max(0, d.y + d.vy * DT));
    if (d.vx * d.vx + d.vy * d.vy > 400) d.a = Math.atan2(d.vy, d.vx);

    if (d.kind === 2) {                                             // les mini-tanks (Factory) tirent sur leur cible
      d.shootCd -= DT;
      const tg = d.tg;
      if (tg && d.shootCd <= 0) {
        const ang = Math.atan2(tg.y - d.y, tg.x - d.x);
        const b = new Bullet(w.nextId++, d.owner, d.team, 0, d.x + Math.cos(ang) * d.r, d.y + Math.sin(ang) * d.r,
          Math.cos(ang) * 520, Math.sin(ang) * 520, 6, d.dmg * 9, 1, 1.1);
        w.bullets.set(b.id, b);
        d.shootCd = 0.7;
      }
    }
  }
}

export function removeDronesOf(w: World, pid: number): void {
  for (const [id, d] of w.drones) if (d.owner === pid) w.drones.delete(id);
  const o = w.byId.get(pid);
  if (o) o.drones = 0;
}

/** Nécromancien : un carré touché devient un drone carré (plafond de drones). */
export function tryInfect(w: World, m: Body, sq: Shape): boolean {
  const owner = m instanceof Player ? m : m instanceof Drone && m.kind === 1 ? w.byId.get(m.owner) : undefined;
  if (!owner || !owner.alive) return false;
  const cls = owner.def;
  if (cls.nec !== 1 || owner.drones >= cls.dc + cls.dcs * owner.stats[6]) return false;
  const s = owner.stats;
  const hp = 15 + 6 * s[4];
  const d = new Drone(w.nextId++, owner.id, owner.team, sq.x, sq.y, 0, 0, 22, hp, hp, (0.15 + 0.06 * s[5]) * cls.dm, (150 + 25 * s[3]) * cls.sp);
  d.kind = 1; d.a = sq.a; d.orb = Math.random() * 2 * Math.PI;
  w.drones.set(d.id, d);
  owner.drones++;
  sq.hp = -1;
  sq.lastAttacker = -1;                                             // retrait silencieux (ni XP ni explosion)
  w.hitShapes.set(sq.id, sq);
  return true;
}
