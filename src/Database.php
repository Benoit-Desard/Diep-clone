<?php
declare(strict_types=1);

namespace Diep;

use PDO;

/**
 * Accès SQLite (PDO) : connexion, schéma versionné, écritures groupées et requêtes de classement.
 *
 * Choix de performance : WAL + synchronous=NORMAL (un seul fsync par transaction, lecteurs non bloqués).
 * Si WAL est refusé (disque réseau/NFS), on retombe sur le mode DELETE ; `$journalMode` indique le mode obtenu.
 * Toutes les écritures passent par recordGames() : UNE transaction pour tout un lot de parties.
 */
class Database
{
    public const SCHEMA_VERSION = 1;

    private PDO $pdo;
    public readonly string $journalMode;

    public function __construct(public readonly string $path)
    {
        $dir = dirname($path);
        if ($path !== ':memory:' && !is_dir($dir) && !mkdir($dir, 0775, true) && !is_dir($dir)) {
            throw new \RuntimeException("dossier de la base impossible à créer : {$dir}");
        }
        $this->pdo = new PDO('sqlite:' . $path, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
        $this->pdo->exec('PRAGMA busy_timeout = 3000');
        $this->pdo->exec('PRAGMA foreign_keys = ON');
        try {
            $this->journalMode = strtolower((string) $this->pdo->query('PRAGMA journal_mode = WAL')->fetchColumn());
        } catch (\Throwable) {
            $this->journalMode = 'delete';
        }
        $this->pdo->exec('PRAGMA synchronous = NORMAL');
        $this->migrate();
    }

    public function pdo(): PDO
    {
        return $this->pdo;
    }

    /** Crée les tables si besoin ; `PRAGMA user_version` sert de numéro de version pour de futures migrations. */
    private function migrate(): void
    {
        $version = (int) $this->pdo->query('PRAGMA user_version')->fetchColumn();
        if ($version >= self::SCHEMA_VERSION) {
            return;
        }
        $this->pdo->beginTransaction();
        try {
            // Un "joueur" = un pseudo (insensible à la casse). Aucune authentification : le pseudo n'est pas protégé.
            $this->pdo->exec('CREATE TABLE IF NOT EXISTS players (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                name        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
                created_at  INTEGER NOT NULL,
                last_seen   INTEGER NOT NULL,
                games       INTEGER NOT NULL DEFAULT 0,
                kills       INTEGER NOT NULL DEFAULT 0,
                total_score INTEGER NOT NULL DEFAULT 0,
                total_time  INTEGER NOT NULL DEFAULT 0,
                best_score  INTEGER NOT NULL DEFAULT 0,
                best_level  INTEGER NOT NULL DEFAULT 1,
                best_class  TEXT    NOT NULL DEFAULT \'\',
                best_at     INTEGER NOT NULL DEFAULT 0
            )');
            $this->pdo->exec('CREATE INDEX IF NOT EXISTS idx_players_best ON players(best_score DESC)');
            // Une ligne par partie terminée (mort ou déconnexion)
            $this->pdo->exec('CREATE TABLE IF NOT EXISTS scores (
                id         INTEGER PRIMARY KEY AUTOINCREMENT,
                player_id  INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
                name       TEXT    NOT NULL,
                score      INTEGER NOT NULL,
                level      INTEGER NOT NULL,
                class_id   INTEGER NOT NULL,
                class2_id  INTEGER NOT NULL DEFAULT -1,
                class_name TEXT    NOT NULL,
                duration   INTEGER NOT NULL,
                kills      INTEGER NOT NULL DEFAULT 0,
                mode       TEXT    NOT NULL,
                end_reason TEXT    NOT NULL,
                killed_by  TEXT    NOT NULL DEFAULT \'\',
                created_at INTEGER NOT NULL
            )');
            $this->pdo->exec('CREATE INDEX IF NOT EXISTS idx_scores_score ON scores(score DESC)');
            $this->pdo->exec('CREATE INDEX IF NOT EXISTS idx_scores_player ON scores(player_id, score DESC)');
            $this->pdo->exec('PRAGMA user_version = ' . self::SCHEMA_VERSION);
            $this->pdo->commit();
        } catch (\Throwable $e) {
            $this->pdo->rollBack();
            throw $e;
        }
    }

    /**
     * Enregistre un lot de parties dans UNE transaction (un seul fsync, quel que soit le nombre de lignes).
     *
     * @param array<int,array<string,mixed>> $games name, score, level, class_id, class2_id, class_name,
     *        duration, kills, mode, reason, killed_by, at
     */
    public function recordGames(array $games): void
    {
        if ($games === []) {
            return;
        }
        $this->pdo->beginTransaction();
        try {
            // Le meilleur score du joueur (et le niveau/la classe qui vont avec) est tenu à jour par l'upsert
            $upsert = $this->pdo->prepare(
                'INSERT INTO players (name, created_at, last_seen, games, kills, total_score, total_time,
                                      best_score, best_level, best_class, best_at)
                 VALUES (:name, :at, :at, 1, :kills, :score, :dur, :score, :level, :cls, :at)
                 ON CONFLICT(name) DO UPDATE SET
                    last_seen   = excluded.last_seen,
                    games       = games + 1,
                    kills       = kills + excluded.kills,
                    total_score = total_score + excluded.total_score,
                    total_time  = total_time + excluded.total_time,
                    best_level  = CASE WHEN excluded.best_score > best_score THEN excluded.best_level ELSE best_level END,
                    best_class  = CASE WHEN excluded.best_score > best_score THEN excluded.best_class ELSE best_class END,
                    best_at     = CASE WHEN excluded.best_score > best_score THEN excluded.best_at    ELSE best_at    END,
                    best_score  = MAX(best_score, excluded.best_score)'
            );
            $find = $this->pdo->prepare('SELECT id FROM players WHERE name = :name');
            $insert = $this->pdo->prepare(
                'INSERT INTO scores (player_id, name, score, level, class_id, class2_id, class_name, duration, kills,
                                     mode, end_reason, killed_by, created_at)
                 VALUES (:pid, :name, :score, :level, :cid, :cid2, :cname, :dur, :kills, :mode, :reason, :by, :at)'
            );
            foreach ($games as $g) {
                $name = (string) $g['name'];
                $at = (int) $g['at'];
                $upsert->execute([
                    ':name' => $name, ':at' => $at, ':kills' => (int) $g['kills'], ':score' => (int) $g['score'],
                    ':dur' => (int) $g['duration'], ':level' => (int) $g['level'], ':cls' => (string) $g['class_name'],
                ]);
                $find->execute([':name' => $name]);
                $insert->execute([
                    ':pid' => (int) $find->fetchColumn(), ':name' => $name, ':score' => (int) $g['score'],
                    ':level' => (int) $g['level'], ':cid' => (int) $g['class_id'], ':cid2' => (int) $g['class2_id'],
                    ':cname' => (string) $g['class_name'], ':dur' => (int) $g['duration'], ':kills' => (int) $g['kills'],
                    ':mode' => (string) $g['mode'], ':reason' => (string) $g['reason'], ':by' => (string) $g['killed_by'],
                    ':at' => $at,
                ]);
            }
            $this->pdo->commit();
        } catch (\Throwable $e) {
            if ($this->pdo->inTransaction()) {
                $this->pdo->rollBack();
            }
            throw $e;
        }
    }

    /**
     * Classement historique : le meilleur score de chaque joueur (un joueur n'occupe qu'une ligne).
     *
     * @return array<int,array{name:string,score:int,level:int,class:string,at:int,games:int}>
     */
    public function highScores(int $limit = 10): array
    {
        $st = $this->pdo->prepare(
            'SELECT name, best_score AS score, best_level AS level, best_class AS class, best_at AS at, games
               FROM players WHERE best_score > 0 ORDER BY best_score DESC, best_at ASC LIMIT :l'
        );
        $st->bindValue(':l', max(1, $limit), PDO::PARAM_INT);
        $st->execute();
        return $st->fetchAll();
    }

    /**
     * Meilleures parties individuelles (un même joueur peut apparaître plusieurs fois).
     *
     * @return array<int,array<string,mixed>>
     */
    public function topGames(int $limit = 10, ?string $mode = null): array
    {
        $st = $this->pdo->prepare(
            'SELECT name, score, level, class_name AS class, duration, kills, mode, end_reason, created_at AS at
               FROM scores ' . ($mode !== null ? 'WHERE mode = :m ' : '') . 'ORDER BY score DESC, id ASC LIMIT :l'
        );
        if ($mode !== null) {
            $st->bindValue(':m', $mode);
        }
        $st->bindValue(':l', max(1, $limit), PDO::PARAM_INT);
        $st->execute();
        return $st->fetchAll();
    }

    /** @return array<string,mixed>|null statistiques d'un pseudo (null s'il est inconnu) */
    public function playerStats(string $name): ?array
    {
        $st = $this->pdo->prepare(
            'SELECT name, games, kills, total_score, total_time, best_score, best_level, best_class, best_at, created_at, last_seen
               FROM players WHERE name = :n'
        );
        $st->execute([':n' => $name]);
        $row = $st->fetch();
        return $row === false ? null : $row;
    }
}
