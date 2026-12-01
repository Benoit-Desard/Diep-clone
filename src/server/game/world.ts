import { BASE_W, CELL, COLS, DT, MAX_LEVEL, SHAPES, T, TICK_RATE, VIEW_H, VIEW_MARGIN, VIEW_W, WORLD } from '../../shared/consts';
import { classOf, hasClass, TIER2_LEVEL } from '../../shared/classes';
import {
  accelOf, bodyDamageOf, canFuse, canPickSupers, choicesFor, maxHpOf, radiusOf, regenOf, statBase, statMax, stepMovement, XP_TABLE, xBounds,
} from '../../shared/stats';
import {
  EV_DAMAGE, EV_EXPLOSION, EV_SPARK, Ev, InputMsg, MSG_UPDATE, Writer, writeBullet, writeDrone, writeEvent, writeMe, writeShape, writeTank, writeTurret,
} from '../../shared/proto';
import type { GameRecord } from '../db';
import { Body, Bullet, Conn, Drone, Player, Shape, Turret } from './entities';
import { cellIndex, DynGrid, ShapeGrid } from './grid';
import { removeDronesOf, tryInfect, updateBarrels, updateDrones } from './weapons';

type Ent = Player | Drone | Shape;
export type GameOverHook = (game: GameRecord, token: string) => void;

const MAX_R = 64;
const SHIELD_TICKS = 90;
const ALPHA_RESPAWN = 30 * 45;
const CLASH_K = 0.15;         // durabilité perdue par une balle = dégâts de la balle adverse x CLASH_K
const INPUT_QUEUE_MAX = 6;

/**
 * Moteur autoritaire d'UNE salle (FFA ou Équipes). Pas de simulation FIXE (DT) : toutes les durées sont donc
 * déterministes, et le client peut rejouer exactement le même déplacement pour la prédiction.
 */
export class World {
  readonly size = WORLD;
  readonly teams: boolean;
  players = new Map<number, Player>();          // cid -> joueur
  byId = new Map<number, Player>();             // id d'entité -> joueur vivant
  bullets = new Map<number, Bullet>();
  drones = new Map<number, Drone>();
  hitShapes = new Map<number, Shape>();
  turrets: Turret[] = [];
  tickNo = 0;
  nextId = 1;
  lastTickMs = 0;

  private sgrid = new ShapeGrid();
  private dyn = new DynGrid<Player | Drone>();
  private bgrid = new DynGrid<Bullet>();
  private crashers = new Map<number, Shape>();
  private alpha: Shape | null = null;
  private alphaAt = 0;
  private counts: Record<number, number> = { 2: 0, 3: 0, 4: 0, 6: 0 };
  private targets: Record<number, number> = {};
  private bases: number[][] = [];
  private fx: Ev[] = [];
  private activeMask = new Uint8Array(COLS * COLS);
  private activeList: number[] = [];
  private moveShapes: Shape[] = [];
  private moveTo: number[] = [];
  private qa: Ent[] = [];                        // tableaux de travail réutilisés (aucune allocation par requête)
  private qb: Ent[] = [];
  private qd: (Player | Drone)[] = [];
  private qs: Shape[] = [];
  private qbl: Bullet[] = [];
  private w = new Writer();
  private lbW = new Writer(512);
  private lbBytes: Uint8Array = new Uint8Array(0);

  constructor(mode: 'ffa' | 'teams', private onGameOver: GameOverHook | null = null) {
    this.teams = mode === 'teams';
    const area = (WORLD / 4000) ** 2;           // la densité de polygones reste celle de la carte d'origine
    for (const t of [2, 3, 4, 6]) this.targets[t] = Math.round(SHAPES[t].target * area);
    if (this.teams) this.buildBases();
    this.spawnShapes(true);
    this.spawnAlpha();
  }

  get mode(): 'ffa' | 'teams' { return this.teams ? 'teams' : 'ffa'; }
  get shapeCount(): number { return this.counts[2] + this.counts[3] + this.counts[4] + this.counts[6]; }

  // ================================================================== API réseau

  join(cid: number, conn: Conn, name: string, token: string): Player | null {
    const prev = this.players.get(cid);
    if (prev?.alive) return null;
    const p = new Player(cid, name, conn, token);
    p.id = this.nextId++;
    p.born = performance.now();
    p.team = this.teams ? (prev ? prev.team : this.smallerTeam()) : 0;
    [p.x, p.y] = this.spawnPos(p.team);
    p.shield = SHIELD_TICKS;
    p.lastHitTick = this.tickNo;
    this.recalc(p);
    p.hp = p.maxHp;
    this.resetBarrels(p);
    this.players.set(cid, p);
    this.byId.set(p.id, p);

    conn.send(JSON.stringify({ t: 'sp', id: p.id, w: WORLD, md: this.mode, tm: p.team, bs: this.bases }));
    const roster: [number, string, number][] = [];
    for (const q of this.players.values()) if (q.alive) roster.push([q.id, q.name, q.team]);
    conn.send(JSON.stringify({ t: 'nms', l: roster }));
    const hello = JSON.stringify({ t: 'nms', l: [[p.id, p.name, p.team]] });
    for (const q of this.players.values()) if (q !== p && q.alive) q.conn.send(hello);
    return p;
  }

  leave(cid: number): void {
    const p = this.players.get(cid);
    if (!p) return;
    if (p.alive) { this.gameOver(p, 'quit', ''); this.forget(p); }
    removeDronesOf(this, p.id);
    this.byId.delete(p.id);
    this.players.delete(cid);
  }

  input(cid: number, msg: InputMsg): void {
    const p = this.players.get(cid);
    if (!p || !p.alive) return;
    if (p.inputs.length >= INPUT_QUEUE_MAX) p.inputs.shift();    // un client qui spamme n'accumule pas de retard
    p.inputs.push(msg);
  }

  upgrade(cid: number, stat: number): void {
    const p = this.players.get(cid);
    if (!p || !p.alive || !Number.isInteger(stat) || stat < 0 || stat > 7 || p.points < 1) return;
    if (p.stats[stat] >= statMax(p.def, p.supers, stat)) return;
    p.stats[stat]++;
    p.points--;
    this.recalc(p);
  }

  evolve(cid: number, cls: number): void {
    const p = this.players.get(cid);
    if (!p || !p.alive || p.cls2 >= 0 || !hasClass(cls) || !choicesFor(p.cls, p.level).includes(cls)) return;
    p.cls = cls;
    this.recalc(p);
    if (p.def.mxg === 0) {                      // classes sans compétences de balle (Smasher...) : points remboursés
      for (let i = 3; i <= 6; i++) { p.points += p.stats[i]; p.stats[i] = 0; }
    }
    this.resetBarrels(p);
  }

  /** Spécialisation finale : 3 compétences distinctes gagnent +4 crans maximum (définitif). */
  setSupers(cid: number, list: unknown): void {
    const p = this.players.get(cid);
    if (!p || !p.alive || !canPickSupers(p.cls, p.supers) || !Array.isArray(list)) return;
    const ids = new Set<number>();
    for (const v of list) {
      if (!Number.isInteger(v) || v < 0 || v > 7) return;
      ids.add(v);
    }
    if (ids.size !== 3) return;
    for (const i of ids) if (statBase(p.def, i) < 1) return;   // compétence verrouillée pour cette classe
    p.supers = [...ids].sort((a, b) => a - b);
  }

  /** Seconde évolution (niveau 100) : fusionne une 2e classe avec la 1re. Définitif. */
  fuse(cid: number, cls2: number): void {
    const p = this.players.get(cid);
    if (!p || !p.alive || !canFuse(p.level, p.cls, p.cls2) || !hasClass(cls2) || cls2 === p.cls || classOf(cls2, -1).lv < TIER2_LEVEL) return;
    p.cls2 = cls2;
    this.recalc(p);
    this.resetBarrels(p);
  }

  /** Fenêtre du joueur sans focus : il devient invulnérable, intangible et inactif jusqu'à son retour. */
  setAway(cid: number, away: boolean): void {
    const p = this.players.get(cid);
    if (!p || !p.alive || p.away === away) return;
    p.away = away;
    if (away) { p.inputs.length = 0; p.fire = p.rmb = false; p.wasFiring = false; }
  }

  /** Un joueur absent (et ses drones) n'inflige ni ne subit rien, ne peut être ciblé ni touché. */
  private inert(e: Body): boolean {
    if (e instanceof Player) return e.away;
    if (e instanceof Drone) return this.byId.get(e.owner)?.away === true;
    return false;
  }

  toggleSpin(cid: number): void {
    const p = this.players.get(cid);
    if (p?.alive) p.autospin = !p.autospin;
  }

  // ================================================================== boucle de jeu

  tick(): void {
    if (this.players.size === 0) return;        // salle vide : on économise le CPU
    const t0 = performance.now();
    this.tickNo++;
    this.updatePlayers();
    this.computeActive();
    this.updateShapes();
    updateDrones(this);
    this.updateBullets();
    this.buildGrids();
    this.updateCrashers();
    this.updateTurrets();
    this.collideBodies();
    this.collideBulletClashes();
    this.collideBullets();
    this.resolveDeaths();
    this.spawnShapes(false);
    this.broadcast();
    this.lastTickMs = performance.now() - t0;
  }

  // ------------------------------------------------------------------ joueurs

  private updatePlayers(): void {
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const cls = p.def;

      // une entrée consommée par tick (la dernière est répétée si le réseau a du retard)
      const inp = p.inputs.shift();
      if (inp) { p.last = inp; p.ack = inp.seq; }
      const i = p.last;
      p.keys = p.away ? 0 : i.keys; p.dist = i.dist; p.fire = !p.away && i.fire; p.rmb = !p.away && i.rmb;
      if (p.autospin) p.angle += 2.2 * DT; else p.angle = i.angle;
      p.spinA += cls.tsp * DT;

      const [minX, maxX] = xBounds(this.teams, p.team, p.r);
      stepMovement(p, p.keys, accelOf(p.stats[7], cls), p.r, minX, maxX);
      if (this.teams) this.pushOutOfTurrets(p);

      if (p.shield > 0) p.shield--;

      // régénération (accélérée dans sa propre base)
      let regen = regenOf(p.stats[0]);
      const inBase = this.teams && this.inOwnBase(p);
      if (inBase) regen = Math.max(regen, 0.08);
      if (p.hp < p.maxHp && (inBase || this.tickNo - p.lastHitTick > 90)) p.hp = Math.min(p.maxHp, p.hp + p.maxHp * regen * DT);

      // furtivité (Stalker, Manager, Landmine)
      if (cls.st > 0 && !p.fire && !p.rmb && p.vx * p.vx + p.vy * p.vy < 625) p.still++; else p.still = 0;
      p.stealth = cls.st > 0 && p.still >= cls.st;

      if (!p.away) updateBarrels(this, p);       // pas de tir (ni tourelles auto) pendant l'absence
    }
  }

  private pushOutOfTurrets(p: Player): void {
    for (const t of this.turrets) {
      const dx = p.x - t.x;
      if (dx > 200 || dx < -200) continue;
      const dy = p.y - t.y, d2 = dx * dx + dy * dy, rr = p.r + t.r;
      if (d2 >= rr * rr) continue;
      const d = Math.sqrt(d2) || 1;
      p.x += (dx / d) * (rr - d);
      p.y += (dy / d) * (rr - d);
    }
  }

  // ------------------------------------------------------------------ polygones, projectiles, IA

  /** Cellules à simuler : celles qui touchent la zone visible (+ marge) d'au moins un joueur. */
  private computeActive(): void {
    for (const c of this.activeList) this.activeMask[c] = 0;
    this.activeList.length = 0;
    const last = COLS - 1;
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      const hw = (VIEW_W / 2) * p.def.fov + VIEW_MARGIN + 300, hh = (VIEW_H / 2) * p.def.fov + VIEW_MARGIN + 300;
      const cx0 = Math.max(0, ((p.x - hw) / CELL) | 0), cx1 = Math.min(last, ((p.x + hw) / CELL) | 0);
      const cy0 = Math.max(0, ((p.y - hh) / CELL) | 0), cy1 = Math.min(last, ((p.y + hh) / CELL) | 0);
      for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
        const c = cy * COLS + cx;
        if (!this.activeMask[c]) { this.activeMask[c] = 1; this.activeList.push(c); }
      }
    }
  }

  /** Ne simule que les polygones des cellules actives : le coût ne dépend pas de la taille de la carte. */
  private updateShapes(): void {
    const f = Math.exp(-2.5 * DT), w = WORLD;
    this.moveShapes.length = 0; this.moveTo.length = 0;
    for (const cell of this.activeList) {
      const bucket = this.sgrid.cell(cell);
      for (let i = 0; i < bucket.length; i++) {
        const s = bucket[i];
        s.x += (s.vx + s.ox) * DT; s.y += (s.vy + s.oy) * DT;
        s.vx *= f; s.vy *= f; s.a += s.spin * DT;
        if (s.x < s.r) { s.x = s.r; s.ox = Math.abs(s.ox); }
        if (s.x > w - s.r) { s.x = w - s.r; s.ox = -Math.abs(s.ox); }
        if (s.y < s.r) { s.y = s.r; s.oy = Math.abs(s.oy); }
        if (s.y > w - s.r) { s.y = w - s.r; s.oy = -Math.abs(s.oy); }
        if (s.hp < s.maxHp && s.hp > 0 && this.tickNo - s.lastHit > 900) s.hp = Math.min(s.maxHp, s.hp + s.maxHp * 0.05 * DT);   // régénération après 30 s sans dégât
        const nc = cellIndex(s.x, s.y);
        if (nc !== cell) { this.moveShapes.push(s); this.moveTo.push(nc); }
      }
    }
    for (let i = 0; i < this.moveShapes.length; i++) this.sgrid.move(this.moveShapes[i], this.moveTo[i]);

    const a = this.alpha;                       // l'Alpha (hors grille) tourne et se régénère toujours
    if (a) {
      a.a += a.spin * DT;
      if (a.hp < a.maxHp && a.hp > 0 && this.tickNo - a.lastHit > 900) a.hp = Math.min(a.maxHp, a.hp + a.maxHp * 0.02 * DT);
    }
  }

  private updateBullets(): void {
    const lim = WORLD + 50;
    for (const b of this.bullets.values()) {
      b.px = b.x; b.py = b.y;
      b.life -= DT;
      if (b.kind === 1) {                       // piège : freine jusqu'à l'arrêt
        const f = Math.exp(-2.2 * DT);
        b.vx *= f; b.vy *= f; b.a += b.spin * DT;
      } else if (b.kind === 2 && b.vx * b.vx + b.vy * b.vy < b.vmax * b.vmax) {
        const g = 1 + 2.4 * DT;                 // missile : accélère
        b.vx *= g; b.vy *= g;
      }
      b.x += b.vx * DT; b.y += b.vy * DT;
      b.seg = Math.hypot(b.vx, b.vy) * DT;
      if (b.life <= 0 || b.x < -50 || b.y < -50 || b.x > lim || b.y > lim) {
        if (b.kind === 3) this.explode(b);
        this.removeBullet(b);
      }
    }
  }

  removeBullet(b: Bullet): void { b.dead = true; this.bullets.delete(b.id); }

  /** Feu d'artifice : 16 petites balles radiales. */
  private explode(b: Bullet): void {
    for (let i = 0; i < 16; i++) {
      const a = (2 * Math.PI * i) / 16;
      const c = new Bullet(this.nextId++, b.owner, b.team, 0, b.x, b.y, Math.cos(a) * 380, Math.sin(a) * 380, Math.max(4, b.r * 0.35), b.dmg * 0.3, 1, 0.6);
      this.bullets.set(c.id, c);
    }
    this.fx.push([EV_EXPLOSION, b.x, b.y, 2, 30, b.team]);
  }

  /** Crashers : patrouillent près du centre, chargent le joueur le plus proche à vue. */
  private updateCrashers(): void {
    const c = WORLD / 2, sc = WORLD / 4000;
    for (const s of this.crashers.values()) {
      if ((s.id + this.tickNo) % 3 !== 0 || !this.activeMask[s.cell]) continue;
      let best: Player | null = null, bd = 700 * 700;
      this.query(s.x, s.y, 700, false, this.qa);
      for (const e of this.qa) {
        if (!(e instanceof Player) || e.stealth || e.away) continue;
        const dx = e.x - s.x, dy = e.y - s.y, d2 = dx * dx + dy * dy;
        if (d2 < bd) { bd = d2; best = e; }
      }
      if (best) {
        const d = Math.max(1, Math.sqrt(bd));
        s.ox = ((best.x - s.x) / d) * 215; s.oy = ((best.y - s.y) / d) * 215;
      } else {
        let dx = s.tx - s.x, dy = s.ty - s.y;
        if (s.pt <= this.tickNo || dx * dx + dy * dy < 2500) {
          const a = Math.random() * 2 * Math.PI, rad = 900 * sc * Math.sqrt(Math.random());
          s.tx = c + Math.cos(a) * rad; s.ty = c + Math.sin(a) * rad;
          s.pt = this.tickNo + 90 + Math.floor(Math.random() * 150);
          dx = s.tx - s.x; dy = s.ty - s.y;
        }
        const d = Math.max(1, Math.hypot(dx, dy));
        s.ox = (dx / d) * 70; s.oy = (dy / d) * 70;
      }
      s.a = Math.atan2(s.oy, s.ox);
    }
  }

  /** Tourelles de base (mode Équipes) : tirent sur l'ennemi le plus proche. */
  private updateTurrets(): void {
    for (const t of this.turrets) {
      t.cd -= DT;
      let best: Player | null = null, bd = 720 * 720;
      this.query(t.x, t.y, 720, false, this.qa);
      for (const e of this.qa) {
        if (!(e instanceof Player) || e.stealth || e.away || e.team === t.team) continue;
        const dx = e.x - t.x, dy = e.y - t.y, d2 = dx * dx + dy * dy;
        if (d2 < bd) { bd = d2; best = e; }
      }
      if (!best) continue;
      t.a = Math.atan2(best.y - t.y, best.x - t.x);
      if (t.cd <= 0) {
        const b = new Bullet(this.nextId++, t.id, t.team, 0, t.x + Math.cos(t.a) * 52, t.y + Math.sin(t.a) * 52, Math.cos(t.a) * 650, Math.sin(t.a) * 650, 9, 9, 1.5, 1.3);
        this.bullets.set(b.id, b);
        t.cd = 0.45;
      }
    }
  }

  // ================================================================== grilles et requêtes

  private buildGrids(): void {
    this.dyn.clear();
    this.bgrid.clear();
    for (const p of this.players.values()) if (p.alive) this.dyn.insert(p);
    for (const d of this.drones.values()) this.dyn.insert(d);
    for (const b of this.bullets.values()) this.bgrid.insert(b);
  }

  /** Remplit `out` (vidé avant) avec les entités dont le centre est proche du cercle ; $shapes=false ignore les polygones. */
  private query(x: number, y: number, rad: number, shapes: boolean, out: Ent[]): void {
    const m = rad + MAX_R;
    out.length = 0;
    this.queryBox(x - m, y - m, x + m, y + m, shapes, out);
  }

  private queryBox(x0: number, y0: number, x1: number, y1: number, shapes: boolean, out: Ent[]): void {
    if (shapes && this.alpha) out.push(this.alpha);
    this.dyn.queryBox(x0, y0, x1, y1, out as (Player | Drone)[]);
    if (shapes) this.sgrid.queryBox(x0, y0, x1, y1, out as Shape[]);
  }

  /** Cible ennemie la plus proche de (cx, cy) dans le rayon donné. */
  findTarget(src: Player | Drone, cx: number, cy: number, range: number): Body | null {
    let best: Body | null = null, bd = Infinity;
    this.query(cx, cy, range, true, this.qb);
    for (const e of this.qb) {
      if (e.hp <= 0 || (e instanceof Player && (e.stealth || !e.alive)) || this.inert(e) || this.friendly(src, e)) continue;
      const dx = e.x - cx, dy = e.y - cy, d2 = dx * dx + dy * dy, lim = range + e.r;
      if (d2 <= lim * lim && d2 < bd) { bd = d2; best = e; }
    }
    return best;
  }

  validTarget(t: Body | null): boolean {
    if (!t || t.hp <= 0) return false;
    return !this.inert(t) && (!(t instanceof Player) || (t.alive && !t.stealth));
  }

  // ================================================================== collisions

  private ownerOf(e: Ent): number { return e instanceof Player ? e.id : e instanceof Drone ? e.owner : -e.id; }
  private friendly(a: Ent, b: Ent): boolean {
    return this.ownerOf(a) === this.ownerOf(b) || (a.team !== 0 && a.team === b.team);
  }
  private invMass(e: Ent): number {
    if (e instanceof Player) return 1;
    if (e instanceof Drone) return 2.5;
    return e.type === 5 ? 0.01 : e.type === 4 ? 0.9 : 1.4;
  }
  private contactDmg(e: Ent): number {
    return e instanceof Player ? bodyDamageOf(e.stats[2], e.def) : e instanceof Drone ? e.dmg : SHAPES[e.type].dmg;
  }
  private attrib(e: Ent): number { return e instanceof Player ? e.id : e instanceof Drone ? e.owner : 0; }

  /** Sépare deux corps selon leur masse et leur transmet une impulsion. */
  private push(a: Ent, b: Ent, nx: number, ny: number, ov: number): void {
    const ia = this.invMass(a), ib = this.invMass(b), sa = ia / (ia + ib), sb = 1 - sa;
    a.x -= nx * ov * sa; a.y -= ny * ov * sa; b.x += nx * ov * sb; b.y += ny * ov * sb;
    a.vx -= nx * ov * 6 * sa; a.vy -= ny * ov * 6 * sa; b.vx += nx * ov * 6 * sb; b.vy += ny * ov * 6 * sb;
  }

  private dealDamage(t: Ent, dmg: number, by: number): void {
    if (t instanceof Player) { this.hurt(t, dmg, by > 0 ? this.byId.get(by) ?? null : null); return; }
    t.hp -= dmg; t.lastHit = this.tickNo;
    if (t instanceof Shape) this.hitShapes.set(t.id, t);
    if (by > 0) t.lastAttacker = by;
  }

  private hurt(p: Player, dmg: number, by: Player | null): void {
    if (p.shield > 0 || p.away) return;
    p.hp -= dmg; p.lastHitTick = this.tickNo; p.still = 0;      // un tank furtif touché est révélé
    if (by) p.lastAttacker = by.id;
  }

  private collideBodies(): void {
    const movers: (Player | Drone)[] = [];
    for (const p of this.players.values()) if (p.alive) movers.push(p);
    for (const d of this.drones.values()) movers.push(d);

    for (const m of movers) {
      if (m.hp <= 0 || this.inert(m)) continue;
      this.query(m.x, m.y, m.r, true, this.qa);
      for (let i = 0; i < this.qa.length; i++) {
        const o = this.qa[i];
        if (o === m || o.hp <= 0 || this.inert(o)) continue;
        const dx0 = o.x - m.x, dy0 = o.y - m.y, rr = m.r + o.r, d2 = dx0 * dx0 + dy0 * dy0;
        if (d2 >= rr * rr) continue;
        if (!(o instanceof Shape) && o.id < m.id) continue;     // paire déjà traitée depuis l'autre corps
        if (o instanceof Shape && o.type === 2 && tryInfect(this, m, o)) continue;
        const friendly = this.friendly(m, o);
        if (friendly && !(m instanceof Player && o instanceof Player)) continue;   // alliés : rien (sauf tanks coéquipiers qui se poussent)
        let dx = dx0, dy = dy0, d = Math.sqrt(d2);
        if (d < 0.01) { dx = 1; dy = 0; d = 1; }
        this.push(m, o, dx / d, dy / d, rr - d);
        if (friendly) continue;
        this.dealDamage(o, this.contactDmg(m), this.attrib(m));
        this.dealDamage(m, this.contactDmg(o), this.attrib(o));
      }
    }
  }

  /**
   * Balle contre balle : deux projectiles de joueurs (ou équipes) différents se percutent ; chacun perd (dégâts de
   * l'autre x CLASH_K) de durabilité. Grille de balles du tick, voisinage 3x3, chaque paire testée une fois (id croissant),
   * puis approche minimale exacte des deux trajectoires linéaires : pas d'effet tunnel même à haute vitesse.
   */
  private collideBulletClashes(): void {
    if (this.bullets.size < 2) return;
    const last = COLS - 1;
    let sparks = 0;
    for (const b of this.bullets.values()) {
      if (b.hp <= 0) continue;
      const cx = Math.min(last, Math.max(0, (b.x / CELL) | 0)), cy = Math.min(last, Math.max(0, (b.y / CELL) | 0));
      for (let ny = Math.max(0, cy - 1); ny <= Math.min(last, cy + 1); ny++) {
        for (let nx = Math.max(0, cx - 1); nx <= Math.min(last, cx + 1); nx++) {
          const cell = this.bgrid.cell(ny * COLS + nx);
          for (let k = 0; k < cell.length; k++) {
            const o = cell[k];
            if (o.id <= b.id || o.dead || o.hp <= 0 || b.hp <= 0) continue;
            if (o.owner === b.owner || (b.team !== 0 && o.team === b.team)) continue;
            const dx = o.x - b.x, dy = o.y - b.y, reach = b.r + o.r + b.seg + o.seg;
            if (dx * dx + dy * dy > reach * reach || b.clash?.has(o.id)) continue;
            const rx = o.px - b.px, ry = o.py - b.py, vx = o.x - o.px - (b.x - b.px), vy = o.y - o.py - (b.y - b.py), v2 = vx * vx + vy * vy;
            const t = v2 > 1e-6 ? Math.max(0, Math.min(1, -(rx * vx + ry * vy) / v2)) : 0;
            const mx = rx + vx * t, my = ry + vy * t, rr = b.r + o.r;
            if (mx * mx + my * my > rr * rr) continue;
            (b.clash ??= new Set()).add(o.id);
            b.hp -= o.dmg * CLASH_K;
            o.hp -= b.dmg * CLASH_K;
            for (const x of [b, o]) {
              if (x.hp > 0) continue;
              if (x.kind === 3) this.explode(x);                // un feu d'artifice abattu explose quand même
              this.removeBullet(x);
              if (sparks++ < 12) this.fx.push([EV_SPARK, (x.x + x.px) / 2, (x.y + x.py) / 2, 0, 0, 0]);
            }
          }
        }
      }
    }
  }

  private collideBullets(): void {
    for (const b of this.bullets.values()) {
      if (b.dead) continue;
      const trap = b.kind === 1;
      const sx = b.x - b.px, sy = b.y - b.py, seg2 = sx * sx + sy * sy, seg = Math.sqrt(seg2);
      // balayage du segment parcouru ce tick : une balle très rapide ne traverse pas les cibles
      this.query(b.px + sx / 2, b.py + sy / 2, b.r + seg / 2, true, this.qa);
      for (let i = 0; i < this.qa.length; i++) {
        const t = this.qa[i];
        if (t.hp <= 0 || this.ownerOf(t) === b.owner || (b.team !== 0 && t.team === b.team)) continue;
        if ((t instanceof Player && !t.alive) || this.inert(t)) continue;   // les absents sont traversés par les balles
        const last = b.hit?.get(t.id) ?? -999;
        if (trap ? last + 12 > this.tickNo : last !== -999) continue;   // une balle touche une cible une fois ; un piège toutes les 12 ticks
        const u = seg2 > 0.0001 ? Math.max(0, Math.min(1, ((t.x - b.px) * sx + (t.y - b.py) * sy) / seg2)) : 1;
        const bx = b.px + sx * u, by = b.py + sy * u, dx = t.x - bx, dy = t.y - by, rr = t.r + b.r, d2 = dx * dx + dy * dy;
        if (d2 > rr * rr) continue;
        (b.hit ??= new Map()).set(t.id, this.tickNo);
        const dmg = trap ? b.dmg * 0.6 : b.dmg;

        let res: number;
        if (t instanceof Player) { res = 2; this.hurt(t, dmg, this.byId.get(b.owner) ?? null); }
        else {
          res = t instanceof Drone ? 1 : SHAPES[t.type].res;
          t.hp -= dmg; t.lastHit = this.tickNo; t.lastAttacker = b.owner;
          if (t instanceof Shape) this.hitShapes.set(t.id, t);
        }
        const k = 0.03 * this.invMass(t);
        t.vx += b.vx * k; t.vy += b.vy * k;
        if (trap) {                                                     // un piège fait aussi office de mur
          const d = Math.max(1, Math.sqrt(d2)), ov = rr - d, f = 0.5 * Math.min(1, this.invMass(t));
          t.x += (dx / d) * ov * f; t.y += (dy / d) * ov * f;
        }
        this.numEvent(b.owner, t, bx, by, dmg);
        b.pen -= res;
        if (b.pen <= 0) {
          if (b.kind === 3) this.explode(b);
          this.removeBullet(b);
          break;
        }
      }
    }
  }

  /** Chiffres de dégâts flottants : seulement pour l'attaquant et la victime. */
  private numEvent(ownerId: number, t: Ent, x: number, y: number, dmg: number): void {
    const n = Math.max(1, Math.round(dmg));
    const o = this.byId.get(ownerId);
    if (o && o.ev.length < 12) o.ev.push([EV_DAMAGE, x, y, n, 0, 0]);
    if (t instanceof Player && t.shield <= 0 && t.ev.length < 12) t.ev.push([EV_DAMAGE, x, y, n, 1, 0]);
  }

  // ================================================================== morts, XP, progression

  private resolveDeaths(): void {
    for (const [id, s] of this.hitShapes) {
      if (s.hp > 0) continue;
      if (s.lastAttacker >= 0) {
        const k = this.byId.get(s.lastAttacker);
        if (k?.alive) this.addXp(k, SHAPES[s.type].xp);
        this.fx.push([EV_EXPLOSION, s.x, s.y, s.type, s.r, 0]);
      }
      if (s.type === 5) { this.alpha = null; this.alphaAt = this.tickNo + ALPHA_RESPAWN; }
      else { this.counts[s.type]--; this.sgrid.remove(s); this.crashers.delete(id); }
    }
    this.hitShapes.clear();
    for (const [id, d] of this.drones) {
      if (d.hp > 0) continue;
      const o = this.byId.get(d.owner);
      if (o) o.drones = Math.max(0, o.drones - 1);
      this.drones.delete(id);
    }
    for (const p of this.players.values()) if (p.alive && p.hp <= 0) this.kill(p);
  }

  private kill(v: Player): void {
    v.alive = false;
    removeDronesOf(this, v.id);
    this.byId.delete(v.id);
    this.fx.push([EV_EXPLOSION, v.x, v.y, 0, v.r, v.team]);
    const k = this.byId.get(v.lastAttacker);
    if (k?.alive) { this.addXp(k, (v.xp >> 1) + 30); k.kills++; }
    this.gameOver(v, 'death', k?.name ?? '');
    v.conn.send(JSON.stringify({ t: 'd', k: k?.name ?? '', s: v.xp, l: v.level }));
    this.forget(v);
  }

  /** Prévient les autres joueurs que cet id n'existe plus (nettoyage de leur table de pseudos). */
  private forget(p: Player): void {
    const msg = JSON.stringify({ t: 'lv', i: p.id });
    for (const q of this.players.values()) if (q !== p) q.conn.send(msg);
  }

  private addXp(p: Player, xp: number): void {
    p.xp += xp;
    while (p.level < MAX_LEVEL && p.xp >= XP_TABLE[p.level + 1]) { p.level++; p.points++; }   // 1 point par niveau
    this.recalc(p);
  }

  private recalc(p: Player): void {
    p.def = classOf(p.cls, p.cls2);
    p.hasAuto = p.def.bar.some((b) => b.k === 'a');
    const old = p.maxHp;
    p.maxHp = maxHpOf(p.level, p.stats[1], p.def);
    p.hp = Math.min(p.maxHp, p.hp + Math.max(0, p.maxHp - old));
    p.r = radiusOf(p.level, p.def);
  }

  private resetBarrels(p: Player): void {
    const n = Math.max(1, p.def.bar.length);
    p.bcd = new Array(n).fill(0);
    p.ta = new Array(n).fill(p.angle);
    p.tt = [];
  }

  private gameOver(p: Player, reason: string, killer: string): void {
    if (!this.onGameOver) return;
    try {
      this.onGameOver({
        name: p.name, score: p.xp, level: p.level, class_id: p.cls, class2_id: p.cls2, class_name: p.def.n,
        duration: Math.round((performance.now() - p.born) / 1000), kills: p.kills, mode: this.mode, reason, killed_by: killer, at: Math.floor(Date.now() / 1000),
      }, p.token);
    } catch (e) { console.error('[score]', (e as Error).message); }   // une erreur du listener ne doit jamais interrompre la boucle
  }

  // ================================================================== apparition des PNJ

  private spawnShapes(all: boolean): void {
    for (const type of [2, 3, 4, 6]) {
      const missing = this.targets[type] - this.counts[type];
      if (missing <= 0) continue;
      const n = all ? missing : Math.random() < 0.25 ? Math.min(missing, 1 + Math.floor(missing / 40)) : 0;
      for (let i = 0; i < n; i++) this.spawnShape(type);
    }
    if (!all && !this.alpha && this.tickNo >= this.alphaAt) this.spawnAlpha();
  }

  private spawnShape(type: number): void {
    const def = SHAPES[type], c = WORLD / 2, sc = WORLD / 4000;
    let x = 0, y = 0;
    for (let tr = 0; tr < 8; tr++) {
      const a = Math.random() * 2 * Math.PI;
      let d = -1;
      if (type === 4) d = (260 + 740 * Math.random() ** 1.5) * sc;                 // pentagones : concentrés vers le centre
      else if (type === 3) d = (500 + 1100 * Math.sqrt(Math.random())) * sc;
      else if (type === 6) d = (200 + 700 * Math.sqrt(Math.random())) * sc;
      if (d < 0) { x = 80 + Math.random() * (WORLD - 160); y = 80 + Math.random() * (WORLD - 160); }
      else { x = c + Math.cos(a) * d; y = c + Math.sin(a) * d; }
      if (!this.teams || (x > BASE_W + 70 && x < WORLD - BASE_W - 70)) break;
    }
    const s = new Shape(this.nextId++, type, x, y, def.r, def.hp, def.hp);
    s.tx = x; s.ty = y;
    if (type !== 6) { s.a = Math.random() * 2 * Math.PI; s.spin = (Math.random() - 0.5); s.ox = (Math.random() - 0.5) * 16; s.oy = (Math.random() - 0.5) * 16; }
    this.sgrid.add(s);
    if (type === 6) this.crashers.set(s.id, s);
    this.counts[type]++;
  }

  private spawnAlpha(): void {
    const def = SHAPES[5], c = WORLD / 2;
    const s = new Shape(this.nextId++, 5, c, c, def.r, def.hp, def.hp);
    s.a = Math.random() * 2 * Math.PI; s.spin = 0.12;
    this.alpha = s;                                                // trop gros pour la grille
  }

  // ================================================================== mode Équipes

  private buildBases(): void {
    const w = WORLD, bw = BASE_W;
    this.bases = [[0, 0, bw, w, 1], [w - bw, 0, w, w, 2]];
    for (let i = 0; i < 8; i++) {
      const y = (w * (i + 0.5)) / 8;
      this.turrets.push(new Turret(this.nextId++, 1, bw - 40, y), new Turret(this.nextId++, 2, w - bw + 40, y));
    }
  }

  private smallerTeam(): number {
    const n = [0, 0, 0];
    for (const p of this.players.values()) if (p.team > 0) n[p.team]++;
    return n[1] <= n[2] ? 1 : 2;
  }

  private spawnPos(team: number): [number, number] {
    const y = 200 + Math.random() * (WORLD - 400);
    if (!this.teams) return [200 + Math.random() * (WORLD - 400), y];
    return [team === 1 ? 60 + Math.random() * (BASE_W - 160) : WORLD - BASE_W + 100 + Math.random() * (BASE_W - 160), y];
  }

  private inOwnBase(p: Player): boolean { return p.team === 1 ? p.x < BASE_W : p.x > WORLD - BASE_W; }

  // ================================================================== réseau : un snapshot binaire par joueur, filtré par viewport

  private broadcast(): void {
    if (this.tickNo % 6 === 0) this.buildLeaderboard();
    const sendLb = this.tickNo % 6 === 0;
    const fx = this.fx;
    this.fx = [];
    const w = this.w;

    for (const p of this.players.values()) {
      if (!p.alive) { p.ev.length = 0; continue; }
      const cls = p.def, fov = cls.fov;
      let vx = p.x, vy = p.y;
      if (cls.zm === 1 && p.rmb) {              // Predator : le clic droit décale la caméra vers le curseur
        const off = Math.min(p.dist, 900) * 0.9;
        vx += Math.cos(p.angle) * off; vy += Math.sin(p.angle) * off;
      }
      const hw = (VIEW_W / 2) * fov + VIEW_MARGIN, hh = (VIEW_H / 2) * fov + VIEW_MARGIN;
      const x0 = vx - hw, x1 = vx + hw, y0 = vy - hh, y1 = vy + hh;

      w.reset();
      w.u8(MSG_UPDATE); w.u32(this.tickNo);
      writeMe(w, {
        x: p.x, y: p.y, vx: p.vx, vy: p.vy, ack: p.ack, hp: Math.max(0, Math.round(p.hp)), mh: Math.round(p.maxHp), xp: p.xp, lv: p.level, pt: p.points,
        st: p.stats, c: p.cls, c2: p.cls2, dr: p.drones, sp: p.supers, fl: (p.shield > 0 ? 1 : 0) | (p.stealth ? 2 : 0) | (p.away ? 4 : 0),
      });
      const countAt = w.p;
      w.u16(0);
      let count = 0;

      const dq = this.qd; dq.length = 0;
      this.dyn.queryBox(x0, y0, x1, y1, dq);
      for (const e of dq) {
        if (e.x < x0 || e.x > x1 || e.y < y0 || e.y > y1) continue;
        if (e instanceof Player) {
          if (e.stealth && e !== p) continue;   // tank furtif : invisible pour les autres
          writeTank(w, e, e.hasAuto || e.def.tsp > 0);
        } else {
          writeDrone(w, e.id, e.x, e.y, e.a, e.r, Math.round((e.hp / e.maxHp) * 100), e.owner, e.kind, e.team);
        }
        count++;
      }
      const sq = this.qs; sq.length = 0;
      this.sgrid.queryBox(x0, y0, x1, y1, sq);
      if (this.alpha) sq.push(this.alpha);
      for (const s of sq) {
        if (s.x < x0 || s.x > x1 || s.y < y0 || s.y > y1) continue;
        writeShape(w, s.type, s.id, s.x, s.y, s.a, Math.max(0, Math.round((s.hp / s.maxHp) * 100)));
        count++;
      }
      const bq = this.qbl; bq.length = 0;
      this.bgrid.queryBox(x0, y0, x1, y1, bq);
      for (const b of bq) {
        if (b.dead || b.x < x0 || b.x > x1 || b.y < y0 || b.y > y1) continue;
        const type = b.kind === 0 ? T.Bullet : b.kind === 1 ? T.Trap : T.Missile;
        writeBullet(w, type, b.id, b.x, b.y, b.kind === 1 ? b.a : Math.atan2(b.vy, b.vx), b.r, b.owner, b.team);
        count++;
      }
      for (const t of this.turrets) {
        if (t.x >= x0 && t.x <= x1 && t.y >= y0 && t.y <= y1) { writeTurret(w, t.id, t.x, t.y, t.a, t.r, t.team); count++; }
      }
      w.dv.setUint16(countAt, count);

      // évènements : les siens + les explosions visibles
      const evAt = w.p;
      w.u8(0);
      let ne = 0;
      for (const e of p.ev) { writeEvent(w, e); ne++; }
      p.ev.length = 0;
      for (const f of fx) {
        if (ne >= 40) break;
        if (f[1] >= x0 && f[1] <= x1 && f[2] >= y0 && f[2] <= y1) { writeEvent(w, f); ne++; }
      }
      w.dv.setUint8(evAt, ne);

      if (sendLb) w.raw(this.lbBytes); else w.u8(255);
      p.conn.send(w.take());
    }
  }

  private buildLeaderboard(): void {
    const alive: Player[] = [];
    for (const p of this.players.values()) if (p.alive) alive.push(p);
    alive.sort((a, b) => b.xp - a.xp);
    const lw = this.lbW;
    lw.reset();
    const n = Math.min(5, alive.length);
    lw.u8(n);
    for (let i = 0; i < n; i++) { lw.u32(alive[i].id); lw.u32(alive[i].xp); lw.u8(alive[i].team); }
    if (this.teams) {
      const t = [0, 0];
      for (const p of alive) t[p.team - 1] += p.xp;
      lw.u8(1); lw.u32(t[0]); lw.u32(t[1]);
    } else lw.u8(0);
    this.lbBytes = lw.take();
  }
}
export { TICK_RATE };
