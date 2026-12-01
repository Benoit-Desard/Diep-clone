import { BASE_W, DT, MAX_LEVEL, WORLD } from './consts';
import { ClassDef, classOf, getClass } from './classes';

export const SUPER_BONUS = 4;
export const FRICTION_K = 5;                 // frottement (1/s)
const FRICTION = Math.exp(-FRICTION_K * DT);

/** Table d'XP : courbe d'origine jusqu'au niveau 45, puis +5,5 % par niveau. */
export const XP_TABLE: number[] = (() => {
  const t = [0, 0];
  for (let l = 2; l <= 45; l++) t[l] = Math.floor(8 * (l - 1) ** 1.8);
  let inc = t[45] - t[44];
  for (let l = 46; l <= MAX_LEVEL; l++) { inc *= 1.055; t[l] = t[l - 1] + Math.round(inc); }
  return t;
})();

export const maxHpOf = (level: number, hpStat: number, c: ClassDef) => (50 + 2 * (level - 1) + 20 * hpStat) * c.hp;
export const radiusOf = (level: number, c: ClassDef) => (26 + 0.4 * Math.min(level, 45) + 0.1 * Math.max(0, level - 45)) * c.rad;
export const accelOf = (moveStat: number, c: ClassDef) => (240 + 22 * moveStat) * c.mv * FRICTION_K;
export const regenOf = (regenStat: number) => 0.01 + 0.012 * regenStat;           // part des PV max / seconde
export const bodyDamageOf = (bodyStat: number, c: ClassDef) => (0.5 + 0.3 * bodyStat) * c.bd;   // par tick de contact
export const reloadBase = (reloadStat: number, c: ClassDef) => 0.5 * 0.87 ** reloadStat * c.rl;

export const statBase = (c: ClassDef, stat: number) => (stat >= 3 && stat <= 6 ? c.mxg : c.mxb);
export const statMax = (c: ClassDef, supers: readonly number[], stat: number) => statBase(c, stat) + (supers.includes(stat) ? SUPER_BONUS : 0);

/** Classes choisissables maintenant. */
export function choicesFor(cls: number, level: number): number[] {
  return getClass(cls).up.filter((id) => level >= getClass(id).lv);
}
export const canFuse = (level: number, cls: number, cls2: number) => level >= MAX_LEVEL && cls2 < 0 && cls !== 0;
export const canPickSupers = (cls: number, supers: readonly number[]) => supers.length === 0 && getClass(cls).lv >= 45;
export const effClass = (cls: number, cls2: number) => classOf(cls, cls2);

export interface Kinematic { x: number; y: number; vx: number; vy: number }

/**
 * Un pas de déplacement avec inertie : FONCTION UNIQUE utilisée par le serveur et par la prédiction du client,
 * pour que les deux restent synchronisés (même formule, même pas DT).
 */
export function stepMovement(b: Kinematic, keys: number, accel: number, r: number, minX = r, maxX = WORLD - r): void {
  let ax = ((keys & 8) ? 1 : 0) - ((keys & 4) ? 1 : 0);
  let ay = ((keys & 2) ? 1 : 0) - ((keys & 1) ? 1 : 0);
  if (ax !== 0 && ay !== 0) { ax *= Math.SQRT1_2; ay *= Math.SQRT1_2; }
  b.vx = (b.vx + ax * accel * DT) * FRICTION;
  b.vy = (b.vy + ay * accel * DT) * FRICTION;
  b.x = Math.min(maxX, Math.max(minX, b.x + b.vx * DT));
  b.y = Math.min(WORLD - r, Math.max(r, b.y + b.vy * DT));
}

/** Limites horizontales d'un tank : en mode Équipes, la base adverse est un mur infranchissable. */
export function xBounds(teams: boolean, team: number, r: number): [number, number] {
  if (!teams) return [r, WORLD - r];
  return team === 1 ? [r, WORLD - BASE_W - r] : [BASE_W + r, WORLD - r];
}
