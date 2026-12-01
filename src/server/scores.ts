import { Database, GameRecord, PlayerStats } from './db';

type Top = [name: string, score: number, level: number, cls: string, at: number][];

/**
 * Pont entre la boucle de jeu et SQLite, conçu pour ne JAMAIS la ralentir :
 *  - record() : simple ajout dans une file (appelé à la mort d'un joueur) ;
 *  - flush() : appelé par un timer, tout le lot part dans UNE transaction ;
 *  - classement et records personnels servis depuis la mémoire (aucune requête SQL pendant une demande client).
 * Pseudos protégés : le premier jeton (aléatoire, stocké dans le navigateur) qui utilise un pseudo en devient propriétaire.
 */
export class ScoreService {
  private static readonly QUEUE_MAX = 5000;
  private static readonly MAX_ATTEMPTS = 3;
  private queue: (GameRecord & { token: string; tries: number })[] = [];
  private top: Top = [];
  private owners: Map<string, string>;
  private statsCache = new Map<string, PlayerStats | null>();
  saved = 0;
  dropped = 0;
  lastFlushMs = 0;

  constructor(private db: Database, private topSize = 10) {
    this.owners = db.owners();
    this.refresh();
  }

  get topCount(): number { return this.top.length; }

  /** Réserve un pseudo pour un jeton. Faux si un autre jeton le possède déjà. */
  claim(name: string, token: string): boolean {
    const key = name.toLowerCase();
    const owner = this.owners.get(key);
    if (owner === undefined) { this.owners.set(key, token); return true; }
    return owner === token;
  }

  record(game: GameRecord, token: string): void {
    if (game.score < 1) return;
    if (this.queue.length >= ScoreService.QUEUE_MAX) { this.dropped++; return; }
    this.queue.push({ ...game, token, tries: 0 });
  }

  get pending(): number { return this.queue.length; }

  flush(max = 200): number {
    if (!this.queue.length) return 0;
    const batch = this.queue.splice(0, max);
    const t0 = performance.now();
    try {
      this.db.recordGames(batch);
    } catch (e) {
      console.error('[db] écriture impossible :', (e as Error).message);
      const retry = batch.filter((g) => ++g.tries < ScoreService.MAX_ATTEMPTS);
      this.dropped += batch.length - retry.length;
      this.queue = retry.concat(this.queue);
      return 0;
    }
    this.lastFlushMs = performance.now() - t0;
    if (this.lastFlushMs > 20) console.warn(`[db] écriture lente : ${this.lastFlushMs.toFixed(1)} ms pour ${batch.length} parties (voir DIEP_DB)`);
    this.saved += batch.length;
    for (const g of batch) this.statsCache.delete(g.name.toLowerCase());
    this.refresh();
    return batch.length;
  }

  refresh(): void {
    try {
      this.top = this.db.highScores(this.topSize).map((r) => [String(r.name), Number(r.score), Number(r.level), String(r.class), Number(r.at)]);
    } catch (e) {
      console.error('[db] lecture du classement impossible :', (e as Error).message);
    }
  }

  private stats(name: string): PlayerStats | null {
    const k = name.toLowerCase();
    if (!this.statsCache.has(k)) {
      try { this.statsCache.set(k, this.db.playerStats(name)); } catch { return null; }
      if (this.statsCache.size > 500) this.statsCache.clear();
    }
    return this.statsCache.get(k) ?? null;
  }

  /** Message {t:'hs'} : classement en cache + record personnel éventuel. */
  payload(name?: string): string {
    const msg: Record<string, unknown> = { t: 'hs', top: this.top };
    if (name) {
      const s = this.stats(name);
      if (s) msg.pb = { score: s.best_score, level: s.best_level, games: s.games, class: s.best_class };
    }
    return JSON.stringify(msg);
  }
}
