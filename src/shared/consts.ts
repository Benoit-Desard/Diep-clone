/** Constantes partagées client / serveur. */
export const TICK_RATE = 30;
export const DT = 1 / TICK_RATE;           // pas de simulation FIXE (secondes) : serveur et prédiction client l'utilisent tous les deux
export const WORLD = 9000;
export const CELL = 256;
export const COLS = Math.ceil(WORLD / CELL);
export const BASE_W = 640;                 // largeur des bases (mode Équipes)
export const MAX_LEVEL = 100;
export const VIEW_W = 1920;
export const VIEW_H = 1080;
export const VIEW_MARGIN = 150;
export const NAME_MAX = 15;

/** Types d'entités envoyés au client. */
export const T = { Tank: 0, Bullet: 1, Square: 2, Triangle: 3, Pentagon: 4, Alpha: 5, Crasher: 6, Turret: 7, Drone: 8, Trap: 9, Missile: 10 } as const;

/** Polygones : hp, rayon, xp, dégâts de contact PAR TICK, résistance infligée aux balles, population cible (carte 4000²). */
export const SHAPES: Record<number, { hp: number; r: number; xp: number; dmg: number; res: number; target: number }> = {
  2: { hp: 10, r: 24, xp: 10, dmg: 0.2, res: 1, target: 150 },
  3: { hp: 30, r: 26, xp: 25, dmg: 0.45, res: 1.5, target: 45 },
  4: { hp: 100, r: 44, xp: 130, dmg: 0.6, res: 2.5, target: 12 },
  5: { hp: 2500, r: 135, xp: 3000, dmg: 1.5, res: 6, target: 0 },
  6: { hp: 12, r: 16, xp: 15, dmg: 0.9, res: 1, target: 16 },
};

export const STAT_NAMES = ['Régénération', 'PV max', 'Dégâts corporels', 'Vitesse des balles', 'Pénétration', 'Dégâts des balles', 'Rechargement', 'Vitesse de déplacement'];
