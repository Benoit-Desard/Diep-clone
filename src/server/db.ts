import { DatabaseSync, StatementSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface GameRecord {
  name: string; score: number; level: number; class_id: number; class2_id: number; class_name: string;
  duration: number; kills: number; mode: string; reason: string; killed_by: string; at: number;
}
export interface HighScore { name: string; score: number; level: number; class: string; at: number; games: number }
export interface PlayerStats {
  name: string; games: number; kills: number; total_score: number; total_time: number;
  best_score: number; best_level: number; best_class: string; best_at: number; created_at: number; last_seen: number;
}

const SCHEMA_VERSION = 2;

/**
 * SQLite (module natif de Node : aucune compilation). WAL + synchronous=NORMAL : un seul fsync par transaction.
 * Si WAL est refusé (disque réseau), on retombe sur le mode DELETE. Schéma versionné via PRAGMA user_version.
 */
export class Database {
  readonly db: DatabaseSync;
  readonly journalMode: string;
  private readonly stUpsert: StatementSync;
  private readonly stFind: StatementSync;
  private readonly stInsert: StatementSync;
  private readonly stTop: StatementSync;
  private readonly stStats: StatementSync;
  private readonly stOwners: StatementSync;

  constructor(readonly path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON;');
    let jm = 'delete';
    try { jm = String((this.db.prepare('PRAGMA journal_mode = WAL').get() as { journal_mode: string }).journal_mode).toLowerCase(); } catch { /* ignoré */ }
    this.journalMode = jm;
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.migrate();

    this.stUpsert = this.db.prepare(`
      INSERT INTO players (name, token, created_at, last_seen, games, kills, total_score, total_time, best_score, best_level, best_class, best_at)
      VALUES (:name, :token, :at, :at, 1, :kills, :score, :dur, :score, :level, :cls, :at)
      ON CONFLICT(name) DO UPDATE SET
        token = CASE WHEN token = '' THEN excluded.token ELSE token END,
        last_seen = excluded.last_seen, games = games + 1, kills = kills + excluded.kills,
        total_score = total_score + excluded.total_score, total_time = total_time + excluded.total_time,
        best_level = CASE WHEN excluded.best_score > best_score THEN excluded.best_level ELSE best_level END,
        best_class = CASE WHEN excluded.best_score > best_score THEN excluded.best_class ELSE best_class END,
        best_at    = CASE WHEN excluded.best_score > best_score THEN excluded.best_at    ELSE best_at    END,
        best_score = MAX(best_score, excluded.best_score)`);
    this.stFind = this.db.prepare('SELECT id FROM players WHERE name = ?');
    this.stInsert = this.db.prepare(`
      INSERT INTO scores (player_id, name, score, level, class_id, class2_id, class_name, duration, kills, mode, end_reason, killed_by, created_at)
      VALUES (:pid, :name, :score, :level, :cid, :cid2, :cname, :dur, :kills, :mode, :reason, :by, :at)`);
    this.stTop = this.db.prepare(`SELECT name, best_score AS score, best_level AS level, best_class AS class, best_at AS at, games
      FROM players WHERE best_score > 0 ORDER BY best_score DESC, best_at ASC LIMIT ?`);
    this.stStats = this.db.prepare(`SELECT name, games, kills, total_score, total_time, best_score, best_level, best_class, best_at, created_at, last_seen
      FROM players WHERE name = ?`);
    this.stOwners = this.db.prepare("SELECT name, token FROM players WHERE token != ''");
  }

  private migrate(): void {
    const v = Number((this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    if (v >= SCHEMA_VERSION) return;
    this.db.exec('BEGIN');
    try {
      this.db.exec(`CREATE TABLE IF NOT EXISTS players (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, games INTEGER NOT NULL DEFAULT 0, kills INTEGER NOT NULL DEFAULT 0,
        total_score INTEGER NOT NULL DEFAULT 0, total_time INTEGER NOT NULL DEFAULT 0, best_score INTEGER NOT NULL DEFAULT 0,
        best_level INTEGER NOT NULL DEFAULT 1, best_class TEXT NOT NULL DEFAULT '', best_at INTEGER NOT NULL DEFAULT 0)`);
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_players_best ON players(best_score DESC)');
      this.db.exec(`CREATE TABLE IF NOT EXISTS scores (
        id INTEGER PRIMARY KEY AUTOINCREMENT, player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
        name TEXT NOT NULL, score INTEGER NOT NULL, level INTEGER NOT NULL, class_id INTEGER NOT NULL, class2_id INTEGER NOT NULL DEFAULT -1,
        class_name TEXT NOT NULL, duration INTEGER NOT NULL, kills INTEGER NOT NULL DEFAULT 0, mode TEXT NOT NULL,
        end_reason TEXT NOT NULL, killed_by TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL)`);
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_scores_score ON scores(score DESC)');
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_scores_player ON scores(player_id, score DESC)');
      // v1 -> v2 : jeton de propriété du pseudo (le premier à l'utiliser le « possède », sans compte ni mot de passe)
      const cols = this.db.prepare('PRAGMA table_info(players)').all() as { name: string }[];
      if (!cols.some((c) => c.name === 'token')) this.db.exec("ALTER TABLE players ADD COLUMN token TEXT NOT NULL DEFAULT ''");
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Propriétaires de pseudos (nom en minuscules -> jeton), chargés une fois au démarrage. */
  owners(): Map<string, string> {
    const m = new Map<string, string>();
    for (const r of this.stOwners.all() as { name: string; token: string }[]) m.set(r.name.toLowerCase(), r.token);
    return m;
  }

  /** Un lot de parties dans UNE transaction (un seul fsync). */
  recordGames(games: (GameRecord & { token: string })[]): void {
    if (!games.length) return;
    this.db.exec('BEGIN');
    try {
      for (const g of games) {
        this.stUpsert.run({ name: g.name, token: g.token, at: g.at, kills: g.kills, score: g.score, dur: g.duration, level: g.level, cls: g.class_name });
        const pid = (this.stFind.get(g.name) as { id: number }).id;
        this.stInsert.run({ pid, name: g.name, score: g.score, level: g.level, cid: g.class_id, cid2: g.class2_id, cname: g.class_name,
          dur: g.duration, kills: g.kills, mode: g.mode, reason: g.reason, by: g.killed_by, at: g.at });
      }
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignoré */ }
      throw e;
    }
  }

  highScores(limit = 10): HighScore[] { return this.stTop.all(Math.max(1, limit)) as unknown as HighScore[]; }
  playerStats(name: string): PlayerStats | null { return (this.stStats.get(name) as unknown as PlayerStats | undefined) ?? null; }

  topGames(limit = 10): Record<string, unknown>[] {
    return this.db.prepare(`SELECT name, score, level, class_name AS class, duration, kills, mode, end_reason, created_at AS at
      FROM scores ORDER BY score DESC, id ASC LIMIT ?`).all(Math.max(1, limit)) as Record<string, unknown>[];
  }

  close(): void { this.db.close(); }
}
