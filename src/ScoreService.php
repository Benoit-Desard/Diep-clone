<?php
declare(strict_types=1);

namespace Diep;

/**
 * Pont entre la boucle de jeu (30 Hz) et SQLite, conçu pour ne JAMAIS bloquer le jeu :
 *  - record() est appelé à la mort d'un joueur : un simple ajout dans un tableau (quelques microsecondes) ;
 *  - flush() est appelé par un timer (toutes les 2 s) : tout le lot part dans UNE transaction (un seul fsync) ;
 *  - le classement est gardé en mémoire : les clients le lisent sans aucune requête SQL.
 * En cas d'erreur d'écriture, les parties sont remises en file (3 essais) puis abandonnées avec un message.
 */
final class ScoreService
{
    private const QUEUE_MAX = 5000;     // au-delà, on abandonne plutôt que de gonfler la mémoire (base en panne)
    private const MIN_SCORE = 1;        // une partie à 0 point n'est pas enregistrée
    private const MAX_ATTEMPTS = 3;

    /** @var array<int,array<string,mixed>> */
    private array $queue = [];
    /** @var array<int,array{0:string,1:int,2:int,3:string,4:int}> */
    private array $top = [];
    public int $saved = 0;
    public int $dropped = 0;
    public float $lastFlushMs = 0.0;

    public function __construct(private Database $db, private int $topSize = 10)
    {
        $this->refresh();
    }

    /** Appelé à la fin d'une partie (mort ou déconnexion). Ne touche pas au disque. */
    public function record(array $game): void
    {
        if ((int) ($game['score'] ?? 0) < self::MIN_SCORE) {
            return;
        }
        if (count($this->queue) >= self::QUEUE_MAX) {
            $this->dropped++;
            return;
        }
        $game['tries'] = 0;
        $this->queue[] = $game;
    }

    public function pending(): int
    {
        return count($this->queue);
    }

    /** Écrit au plus $max parties en une transaction. @return int nombre de parties écrites */
    public function flush(int $max = 200): int
    {
        if ($this->queue === []) {
            return 0;
        }
        $batch = array_splice($this->queue, 0, $max);
        $t0 = microtime(true);
        try {
            $this->db->recordGames($batch);
        } catch (\Throwable $e) {
            fwrite(STDERR, '[db] écriture impossible : ' . $e->getMessage() . "\n");
            $retry = [];
            foreach ($batch as $g) {
                if (++$g['tries'] < self::MAX_ATTEMPTS) {
                    $retry[] = $g;
                } else {
                    $this->dropped++;
                    fwrite(STDERR, "[db] partie de {$g['name']} abandonnée après " . self::MAX_ATTEMPTS . " essais\n");
                }
            }
            $this->queue = array_merge($retry, $this->queue);
            return 0;
        }
        $this->lastFlushMs = (microtime(true) - $t0) * 1000;
        if ($this->lastFlushMs > 20.0) {
            fwrite(STDERR, sprintf("[db] écriture lente : %.1f ms pour %d parties (base sur un disque réseau ? voir DIEP_DB)\n", $this->lastFlushMs, count($batch)));
        }
        $this->saved += count($batch);
        $this->refresh();
        return count($batch);
    }

    /** Relit le classement depuis SQLite (après une écriture). En cas d'erreur, l'ancien cache est conservé. */
    public function refresh(): void
    {
        try {
            $rows = $this->db->highScores($this->topSize);
        } catch (\Throwable $e) {
            fwrite(STDERR, '[db] lecture du classement impossible : ' . $e->getMessage() . "\n");
            return;
        }
        $this->top = array_map(
            static fn (array $r): array => [(string) $r['name'], (int) $r['score'], (int) $r['level'], (string) $r['class'], (int) $r['at']],
            $rows
        );
    }

    /** @return array<int,array{0:string,1:int,2:int,3:string,4:int}> [pseudo, score, niveau, classe, date] */
    public function top(): array
    {
        return $this->top;
    }

    /** Message {t:'hs'} : classement en cache + (option) record personnel du pseudo demandé (lecture indexée, sans fsync). */
    public function payload(?string $name = null): string
    {
        $msg = ['t' => 'hs', 'top' => $this->top];
        if ($name !== null && $name !== '') {
            try {
                $s = $this->db->playerStats($name);
            } catch (\Throwable) {
                $s = null;
            }
            if ($s !== null) {
                $msg['pb'] = ['score' => (int) $s['best_score'], 'level' => (int) $s['best_level'], 'games' => (int) $s['games'], 'class' => $s['best_class']];
            }
        }
        return json_encode($msg, JSON_UNESCAPED_UNICODE);
    }
}
