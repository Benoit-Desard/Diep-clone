import { InputMsg, Ev } from '../../shared/proto';
import { ClassDef, getClass } from '../../shared/classes';

export interface Conn { send(data: string | Uint8Array): void }

/** Tout ce qui peut être ciblé / percuté. */
export interface Body { id: number; x: number; y: number; vx: number; vy: number; r: number; hp: number; team: number }

export class Player implements Body {
  id = 0;
  team = 0;
  x = 0; y = 0; vx = 0; vy = 0; angle = 0;
  hp = 0; maxHp = 0; r = 26;
  level = 1; xp = 0; points = 0; cls = 0; cls2 = -1; keys = 0;
  def: ClassDef = getClass(0);                 // classe effective (fusion comprise), recalculée à chaque évolution
  stats = [0, 0, 0, 0, 0, 0, 0, 0];
  supers: number[] = [];
  hasAuto = false;
  away = false;                                // fenêtre sans focus : invulnérable et inactif jusqu'au retour
  fire = false; rmb = false; wasFiring = false; alive = true; stealth = false; autospin = false;
  dist = 300; spinA = 0;
  bcd: number[] = [0];                         // recharge de chaque canon (s)
  ta: number[] = [];                           // angle de chaque tourelle auto
  tt: (Body | null)[] = [];                    // cible de chaque tourelle auto
  shield = 0; lastHitTick = 0; lastAttacker = 0; drones = 0; still = 0;
  kills = 0; born = 0;
  inputs: InputMsg[] = [];                     // file d'entrées reçues, une consommée par tick
  last: InputMsg = { seq: 0, keys: 0, angle: 0, dist: 300, fire: false, rmb: false };
  ack = 0;                                     // dernière entrée appliquée (réconciliation côté client)
  ev: Ev[] = [];                               // évènements perso (chiffres de dégâts)
  constructor(readonly cid: number, readonly name: string, readonly conn: Conn, readonly token: string) {}
}

/** Polygone, Alpha Pentagone ou Crasher (types 2 à 6). */
export class Shape implements Body {
  vx = 0; vy = 0; a = 0; spin = 0; ox = 0; oy = 0; tx = 0; ty = 0;
  lastAttacker = 0; team = 0; pt = 0; lastHit = 0;
  cell = -1; slot = -1;                        // position dans la grille persistante (retrait en O(1))
  constructor(public id: number, public type: number, public x: number, public y: number, public r: number, public hp: number, public maxHp: number) {}
}

/** Projectile : kind 0 balle, 1 piège, 2 missile (accélère), 3 feu d'artifice. */
export class Bullet {
  hit: Map<number, number> | null = null;      // cible -> tick du dernier impact (créé à la demande : évite 2 allocations par balle)
  clash: Set<number> | null = null;            // balles ennemies déjà percutées
  a = 0; spin = 0; vmax = 0; px: number; py: number;
  hp: number;                                  // durabilité face aux autres balles
  seg = 0;                                     // distance parcourue ce tick
  dead = false;                                // retirée du monde (la grille de balles du tick peut encore la contenir)
  constructor(public id: number, public owner: number, public team: number, public kind: number,
    public x: number, public y: number, public vx: number, public vy: number, public r: number,
    public dmg: number, public pen: number, public life: number) {
    this.px = x; this.py = y; this.hp = 2 * pen;
  }
}

/** Drone : kind 0 drone, 1 carré nécromancien, 2 mini-tank (Factory), 3 partisan (Battleship). */
export class Drone implements Body {
  a = 0; orb = 0; shootCd = 0; lastAttacker = 0; ttl = 0; kind = 0; lastHit = 0; au = false;
  tg: Body | null = null;
  constructor(public id: number, public owner: number, public team: number, public x: number, public y: number,
    public vx: number, public vy: number, public r: number, public hp: number, public maxHp: number, public dmg: number, public speed: number) {}
}

/** Tourelle de base (mode Équipes). */
export class Turret implements Body {
  a = 0; cd = 0; vx = 0; vy = 0; hp = 1;
  constructor(public id: number, public team: number, public x: number, public y: number, public r = 38) {}
}
