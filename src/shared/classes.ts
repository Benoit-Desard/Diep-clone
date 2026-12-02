/**
 * Arbre d'évolution (54 classes, paliers niv. 1 / 15 / 30 / 45) : SOURCE UNIQUE de vérité, importée telle quelle
 * par le serveur (physique) et par le client (rendu des canons, arbre circulaire, fusion).
 *
 * Canon (Barrel) - clés :
 *   k type : b balle | m missile | f feu d'artifice | t piège | d drone/spawner | a tourelle auto | n décor
 *   l longueur, w largeur (x rayon du tank), o décalage latéral, a angle, d retard 0..1 dans le cycle, fl évasement
 *   dm dégâts, sp vitesse, sz taille, sd dispersion, rl rechargement, rc recul, n projectiles par tir, bh robustesse
 *   tg déclencheur (0 clic gauche, 1 clic droit, 2 les deux), au drones auto, dk type de drone, lf durée de vie, pn pénétration
 *   ra/an/ro montage de tourelle (rayon, angle, tourne avec le tank), rg portée de la tourelle
 */
export interface Barrel {
  k: 'b' | 'm' | 'f' | 't' | 'd' | 'a' | 'n';
  l: number; w: number; o: number; a: number; d: number; fl: number;
  dm: number; sp: number; sz: number; sd: number; rl: number; rc: number; n: number; bh: number;
  tg: number; au: number; dk: number; lf: number; pn: number;
  ra: number; an: number; ro: number; rg: number;
  sh?: 'rect' | 'flare' | 'spawn' | 'trap';   // forme (rendu seulement)
  vl?: number; vw?: number; 
}

export interface ClassDef {
  id: number; n: string; ds: string; lv: number; from: number[]; up: number[]; bar: Barrel[];
  rl: number; dm: number; sp: number; pn: number; lf: number; sd: number; rc: number;
  fov: number; mv: number; bd: number; hp: number; rad: number; bh: number;
  dc: number; dcs: number; shk: number; th: number; st: number; body: number; nec: number;
  mxb: number; mxg: number; zm: number; tsp: number;
}

const FUSION_RATIO = 0.5;   // part de l'écart comblée par la 2e classe quand elle est meilleure
const FUSION_CAP = 1.8;     // gain maximal par caractéristique

const BARREL_DEFAULT: Barrel = {
  k: 'b', l: 1.75, w: 0.84, o: 0, a: 0, d: 0, fl: 0, dm: 1, sp: 1, sz: 1, sd: 0, rl: 1, rc: 1, n: 1, bh: 1,
  tg: 0, au: 0, dk: 0, lf: 1, pn: 1, ra: 0, an: 0, ro: 0, rg: 480,
};
const b = (o: Partial<Barrel> = {}): Barrel => ({ ...BARREL_DEFAULT, ...o });
const ring = (n: number, t: Partial<Barrel>, start = 0, alt = false): Barrel[] =>
  Array.from({ length: n }, (_, i) => b({ ...t, a: start + (2 * Math.PI * i) / n, d: alt ? (i % 2) * 0.5 : 0 }));
const twin = (a: number, t: Partial<Barrel> = {}): Barrel[] => [
  b({ a, o: -0.42, w: 0.6, dm: 0.7, d: 0, ...t }),
  b({ a, o: 0.42, w: 0.6, dm: 0.7, d: 0.5 }),
];
const auto = (o: Partial<Barrel> = {}): Barrel => b({ k: 'a', l: 0.95, w: 0.5, dm: 0.7, rl: 1.6, rc: 0, ...o });

type ClassOpts = Partial<Omit<ClassDef, 'id' | 'n' | 'ds' | 'lv' | 'from' | 'bar' | 'up'>>;
const defs: ClassDef[] = [];
function c(id: number, n: string, ds: string, lv: number, from: number[], bar: Barrel[], o: ClassOpts = {}): void {
  defs[id] = {
    rl: 1, dm: 1, sp: 1, pn: 1, lf: 1, sd: 0, rc: 45, fov: 1, mv: 1, bd: 1, hp: 1, rad: 1, bh: 1,
    dc: 0, dcs: 0, shk: 0, th: 0, st: 0, body: 0, nec: 0, mxb: 7, mxg: 7, zm: 0, tsp: 0,
    ...o, id, n, ds, lv, from, bar, up: [],
  };
}

const P = Math.PI;
// ---- Palier 1
c(0, 'Tank', 'Le tank de départ : polyvalent.', 1, [], [b()]);
// ---- Palier 2 (niveau 15)
c(1, 'Twin', 'Deux canons alternés : cadence doublée, dégâts réduits.', 15, [0], twin(0), { rc: 30 });
c(2, 'Sniper', 'Champ de vision élargi, balles rapides, tir plus lent.', 15, [0], [b({ l: 2.35, w: 0.72 })],
  { rl: 1.5, dm: 1.25, sp: 1.5, pn: 1.3, lf: 1.5, fov: 1.4, rc: 80, shk: 0.3 });
c(3, 'Machine Gun', 'Rafales dispersées par un canon évasé.', 15, [0], [b({ l: 2.0, w: 1.1, fl: 0.13, sd: 0.15 })],
  { rl: 0.5, dm: 0.75, sp: 0.95, pn: 0.8, rc: 18 });
c(4, 'Flank Guard', 'Canon avant et canon arrière : recul quasi nul.', 15, [0],
  [b({l:1.95, w: 0.8, dm: 0.85 }), b({ w: 0.8, dm: 0.85, a: P, d: 0.5 })]);
// ---- Palier 3 (niveau 30)
c(5, 'Triple Shot', 'Trois canons en éventail : couvre une large zone.', 30, [1],
  [b({ l: 1.75, w: 0.56, a: -0.5, dm: 0.55, d: 0.5 }), b({ l: 1.75, w: 0.56, a: 0.5, dm: 0.55, d: 0.5 }), b({ l: 1.95, w: 0.56, dm: 0.55 })]);
c(6, 'Quad Tank', 'Quatre canons en croix, recul annulé.', 30, [1, 4], ring(4, {l: 1.95, w: 0.84, dm: 0.6 }), { rl: 1.1 });
c(7, 'Twin Flank', "Twin à l'avant et à l'arrière.", 30, [1, 4], [...twin(0), ...twin(P, { d: 0.25 })]);
c(8, 'Assassin', 'Vision et portée encore accrues, tir très lent.', 30, [2], [b({ l: 2.6, w: 0.74 })],
  { rl: 2, dm: 1.5, sp: 1.7, pn: 1.6, lf: 1.6, fov: 1.65, rc: 110, shk: 0.45 });
c(9, 'Overseer', 'Deux spawners de drones (8 max) : clic gauche = attaquer, clic droit = fuir.', 30, [2],
  [b({ k: 'd', l: 1.42, w: 1.15, fl: 0.12, a: P / 2 }), b({ k: 'd', l: 1.3, w: 1, fl: 0.12, a: -P / 2 })], { rl: 2, dc: 8, mv: 0.92, fov: 1.1 });
c(10, 'Hunter', 'Canon à double charge : rafale de deux balles.', 30, [2],
  [b({ l: 1.85, w: 1.05, dm: 0.9 }), b({ l: 2.25, w: 0.65, d: 0.12, dm: 0.9 })],
  { rl: 1.6, sp: 1.5, pn: 1.3, lf: 1.4, fov: 1.3, rc: 70, shk: 0.3 });
c(11, 'Trapper', 'Pose des pièges à très forte pénétration (clic gauche ou droit).', 30, [2],
  [b({ k: 't', l: 1.45, w: 0.8, sp: 0.75, pn: 1.6, dm: 1.2, tg: 2 })], { rl: 2, rc: 40 });
c(12, 'Destroyer', 'Un énorme projectile lent, au recul violent.', 30, [3],
  [b({ l: 2.0, w: 1.4, dm: 4.5, sp: 0.8, pn: 2.5 })], { rl: 3.2, rc: 200, shk: 0.7 });
c(13, 'Gunner', 'Quatre mini-canons : tir très rapide, petites balles.', 30, [3],
  [b({ o: -0.55, l: 1.45, w: 0.36, dm: 0.4, d: 0, sd: 0.04 }), b({ o: 0.55, l: 1.45, w: 0.36, dm: 0.4, d: 0.5, sd: 0.04 }),
   b({ o: -0.2, l: 1.7, w: 0.36, dm: 0.4, d: 0.25, sd: 0.04 }), b({ o: 0.2, l: 1.7, w: 0.36, dm: 0.4, d: 0.75, sd: 0.04 })],
  { rl: 0.9, rc: 10, pn: 0.7 });
c(14, 'Shotgun', "Douze plombs à grande vitesse qui s'écartent.", 30, [3],
  [b({ l: 1.8, w: 0.9, n: 12, sd: 0.16, dm: 0.3, sz: 0.45, lf: 0.7 })], { rl: 2.3, rc: 90, sp: 1.15, shk: 0.3 });
c(15, 'Tri-Angle', 'Canons arrière en propulseurs : accélère en tirant.', 30, [4],
  [b({ l: 1.8, w: 0.78, dm: 0.85 }), b({ l: 1.4, w: 0.6, a: P - 0.55, dm: 0.2, d: 0.5, rc: 2.4, bh: 0.4 }),
   b({ l: 1.4, w: 0.6, a: P + 0.55, dm: 0.2, d: 0.5, rc: 2.4, bh: 0.4 })], { mv: 1.15, th: 1, rc: 40 });
c(16, 'Auto 3', 'Trois tourelles automatiques sur un anneau rotatif.', 30, [4],
  [0, 1, 2].map((i) => auto({ ra: 0.78, an: (2 * P * i) / 3, ro: 1 })), { tsp: 0.8 });
c(17, 'Smasher', 'Sans canon : 10 niveaux en compétences corporelles, collisions dévastatrices.', 30, [0], [],
  { bd: 3, hp: 1.3, rad: 1.15, mv: 1.08, body: 1, mxb: 10, mxg: 0, fov: 1.4 });
// ---- Palier 4 (niveau 45)
c(18, 'Triplet', 'Trois canons parallèles : une des cadences les plus élevées.', 45, [5],
  [b({ o: -0.5, l: 1.65, w: 0.5, dm: 0.6 }), b({ o: 0.5, l: 1.65, w: 0.5, dm: 0.6 }), b({ l: 1.95, w: 0.5, dm: 0.6, d: 0.5 })], { rl: 0.9, rc: 35 });
c(19, 'Penta Shot', 'Cinq canons à l\'avant : barrage de balles, fort recul.', 45, [5],
  [b({ l: 1.55, w: 0.5, a: -0.62, dm: 0.5, d: 0.66 }), b({ l: 1.55, w: 0.5, a: 0.62, dm: 0.5, d: 0.66 }),
   b({ l: 1.75, w: 0.5, a: -0.31, dm: 0.5, d: 0.33 }), b({ l: 1.75, w: 0.5, a: 0.31, dm: 0.5, d: 0.33 }), b({ l: 1.95, w: 0.5, dm: 0.5 })],
  { rl: 1.1, rc: 60 });
{
  const spread: Barrel[] = [];
  for (let i = 5; i >= 1; i--) {
    spread.push(b({ l: 1.5, w: 0.34, a: -0.17 * i, dm: 0.25, pn: 1.4 }), b({ l: 1.5, w: 0.34, a: 0.17 * i, dm: 0.25, pn: 1.4 }));
  }
  spread.push(b({ l: 1.8, w: 0.7, dm: 0.6 }));   // central en dernier = au-dessus
  c(20, 'Spread Shot', 'Onze canons tirant en même temps : énorme éventail.', 45, [5], spread, { rl: 1.6, rc: 8 });
}
c(21, 'Octo Tank', 'Huit canons : 360° de balles (touche C : rotation auto).', 45, [6], ring(8, { w: 0.6, dm: 0.55 }, 0, true), { rl: 1.2 });
c(22, 'Auto 5', 'Cinq tourelles automatiques sur un anneau rotatif.', 45, [6, 16],
  [0, 1, 2, 3, 4].map((i) => auto({ ra: 0.8, an: (2 * P * i) / 5, ro: 1 })), { tsp: 0.6 });
c(23, 'Triple Twin', 'Trois paires de canons jumelés à 120°.', 45, [7],
  [...twin(0), ...twin((2 * P) / 3, { d: 0.17 }), ...twin((4 * P) / 3, { d: 0.33 })], { rl: 1.1 });
c(24, 'Battleship', 'Mini-spawners de partisans (vie 4 s) : moitié manuels, moitié auto.', 45, [7, 9],
  [b({ k: 'd', l: 1.1, w: 0.6, a: P / 2 - 0.3, dk: 3, au: 0, rl: 0.4 }), b({ k: 'd', l: 1.1, w: 0.6, a: P / 2 + 0.3, dk: 3, au: 1, rl: 0.4 }),
   b({ k: 'd', l: 1.1, w: 0.6, a: -P / 2 + 0.3, dk: 3, au: 0, rl: 0.4 }), b({ k: 'd', l: 1.1, w: 0.6, a: -P / 2 - 0.3, dk: 3, au: 1, rl: 0.4 })],
  { dc: 14, mv: 0.9 });
c(25, 'Ranger', 'Le plus grand champ de vision du jeu.', 45, [8], [b({ l: 2.45, w: 0.78 })],
  { rl: 2.2, dm: 2, sp: 2, pn: 2, lf: 1.9, fov: 1.95, rc: 150, shk: 0.6, mv: 0.9 });
c(26, 'Stalker', 'Invisible si immobile et sans tirer pendant 2 s.', 45, [8], [b({ l: 2.5, w: 0.7 })],
  { rl: 1.9, dm: 1.7, sp: 1.8, pn: 1.6, lf: 1.6, fov: 1.65, rc: 100, shk: 0.4, st: 60 });
c(27, 'Overlord', 'Quatre spawners : cadence de drones doublée (8 max).', 45, [9], ring(4, { k: 'd', l: 1.5, w: 1.15, fl: 0.12 }),
  { rl: 1, dc: 8, mv: 0.9, fov: 1.15 });
c(28, 'Necromancer', 'Infecte les carrés au contact : armée de 22 à 36 carrés.', 45, [9],
  [b({ k: 'n', l: 1, w: 1.15, a: P / 2 }), b({ k: 'n', l: 1, w: 1.15, a: -P / 2 })], { nec: 1, dc: 22, dcs: 2, mv: 0.95, body: 4 });
c(29, 'Manager', "Un seul spawner (rapide), invisible à l'arrêt.", 45, [9],
  [b({ k: 'd', l: 1.3, w: 1, fl: 0.12, a: P })], { rl: 1.1, dc: 8, st: 60, fov: 1.1 });
c(30, 'Overtrapper', 'Lanceur de pièges + 4 drones (2 manuels, 2 auto).', 45, [9, 11],
  [b({ k: 't', l: 1.45, w: 0.8, sp: 0.75, pn: 1.6, dm: 1.2, tg: 2, rl: 2 }),
   b({ k: 'd', l: 1.2, w: 0.9, a: P / 2, au: 0 }), b({ k: 'd', l: 1.2, w: 0.9, a: -P / 2, au: 0 }),
   b({ k: 'd', l: 1.2, w: 0.9, a: P - 0.5, au: 1 }), b({ k: 'd', l: 1.2, w: 0.9, a: P + 0.5, au: 1 })],
  { rl: 1, dc: 4, rc: 40 });
c(31, 'Factory', "Fabrique jusqu'à 6 mini-tanks qui suivent le curseur.", 45, [9],
  [b({ k: 'd', l: 1.45, w: 1.3, fl: 0.1, dk: 2, sh: 'flare' })], { rl: 4, dc: 6, mv: 0.9,body: 4 });
c(32, 'Predator', 'Trois canons empilés. Clic droit : zoom vers le curseur.', 45, [10],
  [b({ l: 1.66, w: 1.4, dm: 0.85 }), b({ l: 1.9, w: 1.05, d: 0.1, dm: 0.85 }), b({ l: 2.25, w: 0.7, d: 0.2, dm: 0.85 })],
  { rl: 1.8, sp: 1.6, pn: 1.4, lf: 1.4, fov: 1.4, rc: 80, shk: 0.4, zm: 1 });
c(33, 'Streamliner', 'Cinq canons courts en cascade : quasi-laser de petites balles.', 45, [10, 13],
  [0, 1, 2, 3, 4].map((i) => b({ l: 1.35 + 0.14 * i, w: 0.42, vw: 0.8 - 0.1 * i, dm: 0.32, d: i * 0.2, sd: 0.03 })),
  { rl: 1, fov: 1.3, rc: 8, pn: 1.2 });
c(34, 'Tri-Trapper', 'Trois lanceurs : pièges triplés, durée réduite.', 45, [11],
  [b({ k: 't', l: 1.4, w: 0.75, sp: 0.75, dm: 1.1, tg: 2 }), b({ k: 't', l: 1.4, w: 0.75, sp: 0.75, dm: 1.1, tg: 2, a: -0.7 }),
   b({ k: 't', l: 1.4, w: 0.75, sp: 0.75, dm: 1.1, tg: 2, a: 0.7 })], { rl: 1.4, lf: 0.6, rc: 30 });
c(35, 'Gunner Trapper', 'Deux mini-canons devant, lanceur de pièges derrière.', 45, [11, 13],
  [b({ o: -0.4, l: 1.65, w: 0.38, dm: 0.4, pn: 2, rl: 1.6 }), b({ o: 0.4, l: 1.65, w: 0.38, dm: 0.4, pn: 2, rl: 1.6, d: 0.5 }),
   b({ k: 't', l: 1.4, w: 0.9, a: P, sp: 0.75, dm: 1, tg: 2, rl: 1.4 })], { rc: 12 });
c(36, 'Mega Trapper', 'Lanceur géant : méga-pièges très résistants.', 45, [11],
  [b({ k: 't', l: 1.9, w: 1.35, sz: 1.5, sp: 0.75, dm: 2, pn: 2, tg: 2 })], { rl: 2.4, lf: 0.7, rc: 60 });
c(37, 'Auto Trapper', 'Trapper + tourelle automatique au centre.', 45, [11],
  [b({ k: 't', l: 1.45, w: 0.8, sp: 0.75, pn: 1.6, dm: 1.2, tg: 2 }), auto()], { rl: 2, rc: 40 });
c(38, 'Hybrid', 'Canon Destroyer + spawner arrière (2 drones auto).', 45, [12],
  [b({ l: 2.0, w: 1.35, dm: 4.5, sp: 0.8, pn: 2.5, rl: 1 }), b({ k: 'd', l: 1.2, w: 0.9, a: P, au: 1, rl: 1 })],
  { rl: 3.2, rc: 170, dc: 2, shk: 0.6 });
c(39, 'Annihilator', 'Projectile encore plus gros et plus puissant.', 45, [12],
  [b({ l: 2.0, w: 1.95, dm: 5.5, sp: 0.8, pn: 3 })], { rl: 3.2, rc: 260, shk: 0.9 });
c(40, 'Skimmer', 'Missile accélérant + deux petits canons latéraux.', 45, [12],
  [b({ k: 'm', l: 1.9, w: 1.25, fl: 0.22, dm: 2.4, pn: 2 }), b({ l: 1.2, w: 0.34, a: P / 2, dm: 0.3, rl: 1.2, rc: 0.4 }),
   b({ l: 1.2, w: 0.34, a: -P / 2, dm: 0.3, rl: 1.2, rc: 0.4, d: 0.5 })], { rl: 3, rc: 120, shk: 0.5 });
c(41, 'Rocketeer', 'Missiles ultra-pénétrants qui accélèrent.', 45, [12],
  [b({ k: 'm', l: 1.9, w: 1, dm: 1.8, pn: 4, lf: 1.3 }), b({ k: 'n', l: 0.9, w: 0.45, a: P })], { rl: 2.6, rc: 120, shk: 0.4 });
c(42, 'Glider', 'Missiles à double propulseur arrière.', 45, [12],
  [b({ k: 'm', l: 1.9, w: 1, dm: 2, pn: 2.5 }), b({ k: 'n', l: 0.95, w: 0.35, a: P - 0.6 }), b({ k: 'n', l: 0.95, w: 0.35, a: P + 0.6 })],
  { rl: 2.4, rc: 110, shk: 0.4 });
c(43, 'Firework', 'Explose en 16 balles en fin de course.', 45, [12],
  [b({ k: 'f', l: 1.9, w: 1, dm: 2, lf: 0.8 })], { rl: 2.6, rc: 110, shk: 0.4 });
c(44, 'Auto Gunner', 'Gunner + tourelle automatique au centre.', 45, [13, 16],
  [b({ o: -0.55, l: 1.45, w: 0.36, dm: 0.4, d: 0, sd: 0.04 }), b({ o: 0.55, l: 1.45, w: 0.36, dm: 0.4, d: 0.5, sd: 0.04 }),
   b({ o: -0.2, l: 1.7, w: 0.36, dm: 0.4, d: 0.25, sd: 0.04 }), b({ o: 0.2, l: 1.7, w: 0.36, dm: 0.4, d: 0.75, sd: 0.04 }), auto({ rg: 600 })],
  { rl: 1, rc: 10, pn: 0.7, fov: 1.15 });
c(45, 'Pellet Shot', "Trente plombs d'un coup.", 45, [14],
  [b({ l: 1.8, w: 1.1, n: 30, sd: 0.2, dm: 0.22, sz: 0.4, lf: 0.7 })], { rl: 2.4, rc: 120, sp: 1.15, fov: 1.2, shk: 0.4 });
c(46, 'Dual-Barrel', 'Deux fusils : le second tire au clic droit.', 45, [14],
  [b({ o: -0.45, l: 1.8, w: 0.7, n: 12, sd: 0.16, dm: 0.3, sz: 0.45, lf: 0.7, tg: 0 }),
   b({ o: 0.45, l: 1.8, w: 0.7, n: 12, sd: 0.16, dm: 0.3, sz: 0.45, lf: 0.7, tg: 1 })], { rl: 2, rc: 90, sp: 1.15, shk: 0.3 });
c(47, 'Sprayer', 'Gros canon de mitrailleuse + petit canon précis.', 45, [3],
  [b({ l: 1.75, w: 0.7, fl: 0.3, sd: 0.2, dm: 0.7 }), b({ l: 1.95, w: 0.3, dm: 0.12, rl: 0.5, d: 0.5 })], { rl: 0.45, rc: 22, pn: 0.9 });
c(48, 'Booster', 'Quatre propulseurs arrière : vitesse de pointe.', 45, [15],
  [b({ l: 1.8, w: 0.78, dm: 0.85 }), b({ l: 1.4, w: 0.55, a: P - 0.35, dm: 0.2, d: 0.5, rc: 2.8, bh: 0.4 }),
   b({ l: 1.4, w: 0.55, a: P + 0.35, dm: 0.2, d: 0.5, rc: 2.8, bh: 0.4 }), b({ l: 1.4, w: 0.55, a: P - 0.8, dm: 0.2, d: 0, rc: 2.8, bh: 0.4 }),
   b({ l: 1.4, w: 0.55, a: P + 0.8, dm: 0.2, d: 0, rc: 2.8, bh: 0.4 })], { mv: 1.25, th: 1, rc: 40 });
c(49, 'Fighter', 'Tri-Angle avec deux canons latéraux.', 45, [15],
  [b({ l: 1.8, w: 0.78, dm: 0.85 }), b({ l: 1.5, w: 0.6, a: P / 2, dm: 0.55, d: 0.25 }), b({ l: 1.5, w: 0.6, a: -P / 2, dm: 0.55, d: 0.75 }),
   b({ l: 1.4, w: 0.6, a: P - 0.55, dm: 0.2, d: 0.5, rc: 2.4, bh: 0.4 }), b({ l: 1.4, w: 0.6, a: P + 0.55, dm: 0.2, d: 0.5, rc: 2.4, bh: 0.4 })],
  { mv: 1.2, th: 1, rc: 40 });
c(50, 'Landmine', "Smasher invisible après 13 s d'immobilité.", 45, [17], [],
  { bd: 3, hp: 1.3, rad: 1.15, mv: 1.08, body: 3, mxb: 10, mxg: 0, fov: 1.4, st: 390 });
c(51, 'Auto Smasher', 'Smasher + tourelle auto : 10 niveaux partout.', 45, [17], [auto({ rg: 600 })],
  { bd: 2.4, hp: 1.2, rad: 1.15, mv: 1.05, body: 1, mxb: 10, mxg: 10, fov: 1.4 });
c(52, 'Spike', 'Dégâts de collision maximaux : le plus résistant au corps à corps.', 45, [17], [],
  { bd: 4.5, hp: 1.7, rad: 1.2, mv: 1, body: 2, mxb: 10, mxg: 0, fov: 1.4 });
c(53, 'Auto Tank', 'Tank de base + tourelle automatique de soutien.', 45, [0], [b(), auto()]);

// Robustesse des balles ('bh') : durabilité = 2 x pénétration x bh. Face à une balle ennemie, chacune perd (dégâts adverses x 0,15).
const BH: Record<number, number> = {
  1: 0.8, 2: 2.0, 3: 0.5, 5: 0.7, 6: 0.8, 7: 0.8, 8: 2.5, 10: 1.8, 12: 6.0, 13: 0.4, 14: 0.35, 15: 0.8, 16: 0.6, 18: 0.6, 19: 0.5,
  20: 0.4, 21: 0.6, 22: 0.6, 23: 0.7, 25: 3.0, 26: 2.2, 32: 2.0, 33: 0.4, 35: 0.6, 36: 1.5, 38: 6.0, 39: 8.0, 40: 4.0, 41: 3.0,
  42: 3.0, 43: 2.5, 44: 0.4, 45: 0.3, 46: 0.35, 47: 0.5, 48: 0.8, 49: 0.8,
};
for (const [id, v] of Object.entries(BH)) defs[Number(id)].bh = v;
for (const d of defs) for (const p of d.from) defs[p].up.push(d.id);

export const CLASSES: readonly ClassDef[] = defs;
export const CLASS_COUNT = defs.length;
export const hasClass = (id: number) => Number.isInteger(id) && id >= 0 && id < defs.length;
export const getClass = (id: number): ClassDef => defs[id] ?? defs[0];

// ---------------------------------------------------------------- seconde évolution (niveau 100) : fusion de deux classes
export const TIER2_LEVEL = 15;   // niveau minimal de la 2e classe

/** Améliore la caractéristique de la 1re classe de FUSION_RATIO de l'écart avec la 2e (si elle est meilleure), plafonné. */
function blend(p: number, s: number, higherIsBetter: boolean): number {
  if (higherIsBetter) return s <= p ? p : Math.min(p + FUSION_RATIO * (s - p), p * FUSION_CAP);
  return s >= p ? p : Math.max(p + FUSION_RATIO * (s - p), p / FUSION_CAP);
}

function fuse(p: ClassDef, s: ClassDef): ClassDef {
  const out: ClassDef = { ...p };
  out.n = `${p.n} + ${s.n}`;
  out.ds = `Fusion : canons de ${p.n}, caractéristiques et capacités de ${s.n}.`;
  const hasWeapon = p.bar.some((x) => x.k !== 'n');
  const extra = hasWeapon ? s.bar.filter((x) => ['d', 't', 'a', 'm', 'f'].includes(x.k) || (x.k === 'n' && s.nec === 1)) : s.bar;
  out.bar = [...p.bar, ...extra];
  for (const k of ['dm', 'sp', 'pn', 'lf', 'bh', 'fov', 'mv', 'bd', 'hp'] as const) out[k] = blend(p[k], s[k], true);
  for (const k of ['rl', 'sd', 'rc'] as const) out[k] = blend(p[k], s[k], false);
  for (const k of ['rad', 'dc', 'dcs', 'shk', 'th', 'nec', 'zm', 'tsp', 'mxb', 'mxg'] as const) out[k] = Math.max(p[k], s[k]);
  const st = [p.st, s.st].filter((v) => v > 0);
  out.st = st.length ? Math.min(...st) : 0;
  out.body = p.body || s.body;
  return out;
}

const fusedCache = new Map<number, ClassDef>();
/** Classe réellement jouée : la 1re, ou la fusion (a, b) après la seconde évolution. Mise en cache. */
export function classOf(a: number, b2: number): ClassDef {
  if (b2 < 0) return getClass(a);
  const key = a * 1000 + b2;
  let d = fusedCache.get(key);
  if (!d) { d = fuse(getClass(a), getClass(b2)); fusedCache.set(key, d); }
  return d;
}
