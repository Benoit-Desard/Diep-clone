<?php
declare(strict_types=1);

// Classement depuis le terminal :  php scores.php [limite=10] [pseudo]
// La base est lue en lecture seule logique : on peut l'utiliser pendant que le serveur tourne.
require_once __DIR__ . '/src/Database.php';

use Diep\Database;

$path = getenv('DIEP_DB') ?: __DIR__ . '/database.db';
if (!is_file($path)) {
    fwrite(STDERR, "Aucune base trouvée ({$path}). Lance d'abord le serveur.\n");
    exit(1);
}
$db = new Database($path);
$limit = isset($argv[1]) && ctype_digit($argv[1]) ? (int) $argv[1] : 10;
$fmt = static fn (int $t): string => $t > 0 ? date('d/m/Y H:i', $t) : '-';

if (isset($argv[2])) {
    $s = $db->playerStats($argv[2]);
    if ($s === null) {
        echo "Pseudo inconnu : {$argv[2]}\n";
        exit(0);
    }
    printf("%s : %d parties, %d éliminations, meilleur score %d (niveau %d, %s, le %s), temps de jeu %d min\n",
        $s['name'], $s['games'], $s['kills'], $s['best_score'], $s['best_level'], $s['best_class'], $fmt((int) $s['best_at']), intdiv((int) $s['total_time'], 60));
    exit(0);
}

echo "== Meilleurs joueurs ==\n";
foreach ($db->highScores($limit) as $i => $r) {
    printf("%2d. %-15s %8d pts  niv. %-3d %-28s %s  (%d parties)\n", $i + 1, $r['name'], $r['score'], $r['level'], $r['class'], $fmt((int) $r['at']), $r['games']);
}
echo "\n== Meilleures parties ==\n";
foreach ($db->topGames($limit) as $i => $r) {
    printf("%2d. %-15s %8d pts  niv. %-3d %-28s %4ds  %d kills  %-5s %s\n", $i + 1, $r['name'], $r['score'], $r['level'], $r['class'], $r['duration'], $r['kills'], $r['mode'], $fmt((int) $r['at']));
}
