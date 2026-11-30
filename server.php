<?php
declare(strict_types=1);

// Ratchet 0.4 utilise des propriétés dynamiques (dépréciées en PHP 8.2+) : on masque ces notices.
error_reporting(E_ALL & ~E_DEPRECATED);

require __DIR__ . '/vendor/autoload.php';
// Chargement explicite : fonctionne même si l'autoload PSR-4 n'est pas configuré dans composer.json.
require_once __DIR__ . '/src/ClassTree.php';
require_once __DIR__ . '/src/GameEngine.php';
require_once __DIR__ . '/src/GameServer.php';
require_once __DIR__ . '/src/Database.php';
require_once __DIR__ . '/src/ScoreService.php';

use Diep\Database;
use Diep\GameEngine;
use Diep\GameServer;
use Diep\ScoreService;
use Ratchet\Http\HttpServer;
use Ratchet\Server\IoServer;
use Ratchet\WebSocket\WsServer;
use React\EventLoop\Loop;
use React\Socket\SocketServer;

$port = (int) (getenv('WS_PORT') ?: 8080);

$loop    = Loop::get();

// Persistance SQLite (scores, pseudos). DIEP_DB permet de choisir l'emplacement (ex. /tmp/diep.db si le dossier est un disque réseau).
// Si la base est inutilisable, le jeu démarre quand même, simplement sans sauvegarde.
$scores = null;
try {
    $db = new Database(getenv('DIEP_DB') ?: __DIR__ . '/database.db');
    $scores = new ScoreService($db);
    echo "Base SQLite : {$db->path} (journal {$db->journalMode}, " . count($scores->top()) . " score(s) au classement)\n";
} catch (\Throwable $e) {
    fwrite(STDERR, '[db] persistance désactivée : ' . $e->getMessage() . "\n");
}
// À la mort d'un joueur : simple ajout en file d'attente (jamais d'accès disque dans la boucle de jeu)
$onGameOver = $scores === null ? null : static function (array $game) use ($scores): void {
    $scores->record($game);
};

$engines = ['ffa' => new GameEngine('ffa', $onGameOver), 'teams' => new GameEngine('teams', $onGameOver)];
$socket  = new SocketServer("0.0.0.0:{$port}", [], $loop);

new IoServer(new HttpServer(new WsServer(new GameServer($engines, $scores))), $socket, $loop);

// Boucle de jeu : tickrate fixe de 30 Hz (33.3 ms) pour chaque salle
$stats = ['n' => 0, 'sum' => 0.0, 'max' => 0.0];
$loop->addPeriodicTimer(1 / GameEngine::TICK, static function () use ($engines, &$stats): void {
    $t0 = microtime(true);
    foreach ($engines as $mode => $engine) {
        try {
            $engine->tick();
        } catch (\Throwable $e) {
            fwrite(STDERR, sprintf("[tick %s] %s (%s:%d)\n", $mode, $e->getMessage(), $e->getFile(), $e->getLine()));
        }
    }
    $ms = (microtime(true) - $t0) * 1000;
    $stats['n']++;
    $stats['sum'] += $ms;
    $stats['max'] = max($stats['max'], $ms);
});

// Surveillance : signale (toutes les 10 s) si les ticks approchent du budget de 33 ms
$loop->addPeriodicTimer(10.0, static function () use (&$stats): void {
    if ($stats['n'] > 0 && ($stats['max'] > 25.0 || $stats['sum'] / $stats['n'] > 15.0)) {
        fwrite(STDERR, sprintf("[perf] tick moyen %.1f ms, max %.1f ms (budget 33 ms)\n", $stats['sum'] / $stats['n'], $stats['max']));
    }
    $stats = ['n' => 0, 'sum' => 0.0, 'max' => 0.0];
});

// Écriture groupée des parties terminées : toutes les 2 s, en une seule transaction
if ($scores !== null) {
    $loop->addPeriodicTimer(2.0, static function () use ($scores): void {
        $scores->flush();
    });
    // Rien n'est perdu à l'arrêt : dernier vidage à la fermeture (Ctrl+C, kill, fin normale)
    $flushAll = static function () use ($scores): void {
        $scores->flush(PHP_INT_MAX);
    };
    register_shutdown_function($flushAll);
    if (function_exists('pcntl_signal')) {
        foreach ([SIGINT, SIGTERM] as $sig) {
            $loop->addSignal($sig, static function () use ($flushAll, $loop): void {
                echo "\nArrêt : sauvegarde des scores...\n";
                $flushAll();
                $loop->stop();
            });
        }
    }
}

echo "Diep.LAN : WebSocket sur ws://0.0.0.0:{$port} - salles FFA + Équipes - " . GameEngine::TICK . " Hz\n";
$loop->run();
