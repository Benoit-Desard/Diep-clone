<?php
declare(strict_types=1);

namespace Diep;

use Ratchet\ConnectionInterface;
use Ratchet\MessageComponentInterface;

/**
 * Couche réseau : héberge plusieurs salles (modes de jeu) et route les messages vers le bon moteur.
 *
 * Client -> serveur (clés courtes) :
 *   {"t":"j","n":"pseudo","m":"ffa"|"teams"}  rejoindre / rejouer dans un mode
 *   {"t":"i","k":5,"a":1.57,"d":300,"f":1,"g":0}  inputs : k masque (1 haut, 2 bas, 4 gauche, 8 droite),
 *                                                 a angle, d distance curseur, f tir (clic gauche), g clic droit
 *   {"t":"s","i":3}   améliorer la compétence n°i (0-7)
 *   {"t":"c","c":12}  choisir la classe d'id c
 *   {"t":"z"}         activer/désactiver la rotation automatique
 *   {"t":"p","k":"t"}  ping « overlay de choix ouvert » (k : t = arbre/fusion, s = super-compétences) à renvoyer tant qu'il est ouvert
 *   {"t":"x","s":[0,3,6]}  spécialisation finale : 3 compétences à +4 crans
 *   {"t":"f","c":2}   seconde évolution (niveau 100) : fusionne la classe c avec la sienne
 *   {"t":"hs","n":"pseudo"}  classement historique (+ record du pseudo) ; répond {t:'hs', top:[[pseudo,score,niveau,classe,date]], pb:{...}}
 */
final class GameServer implements MessageComponentInterface
{
    /** @var array<string,GameEngine> */
    private array $engines;
    private \SplObjectStorage $ids;
    /** @var array<int,string> cid => mode de la salle */
    private array $room = [];
    /** @var array<int,float> dernier classement demandé par connexion (limite : 1 requête / seconde) */
    private array $lastHs = [];
    private int $next = 0;

    /** @param array<string,GameEngine> $engines */
    public function __construct(array $engines, private ?ScoreService $scores = null)
    {
        $this->engines = $engines;
        $this->ids = new \SplObjectStorage();
    }

    public function onOpen(ConnectionInterface $conn): void
    {
        $this->ids[$conn] = ++$this->next;
    }

    public function onMessage(ConnectionInterface $from, $msg): void
    {
        if (!isset($this->ids[$from]) || strlen((string) $msg) > 512) {
            return;
        }
        $d = json_decode((string) $msg, true);
        if (!is_array($d)) {
            return;
        }
        $cid = $this->ids[$from];

        if (($d['t'] ?? '') === 'hs') {          // classement historique : servi depuis le cache mémoire
            $now = microtime(true);
            if ($now - ($this->lastHs[$cid] ?? 0.0) >= 1.0) {
                $this->lastHs[$cid] = $now;
                $name = is_string($d['n'] ?? null) ? mb_substr(trim($d['n']), 0, 15) : null;
                $from->send($this->scores?->payload($name) ?? '{"t":"hs","top":[],"off":1}');
            }
            return;
        }

        if (($d['t'] ?? '') === 'j') {
            $mode = ($d['m'] ?? 'ffa') === 'teams' ? 'teams' : 'ffa';
            if (isset($this->room[$cid]) && $this->room[$cid] !== $mode) {
                $this->engines[$this->room[$cid]]->leave($cid);
            }
            $this->room[$cid] = $mode;
            $this->engines[$mode]->join($cid, $from, is_string($d['n'] ?? null) ? $d['n'] : '');
            return;
        }

        $engine = isset($this->room[$cid]) ? $this->engines[$this->room[$cid]] : null;
        if ($engine === null) {
            return;
        }
        switch ($d['t'] ?? '') {
            case 'i': $engine->input($cid, $d); break;
            case 's': $engine->upgrade($cid, (int) ($d['i'] ?? -1)); break;
            case 'c': $engine->evolve($cid, (int) ($d['c'] ?? -1)); break;
            case 'z': $engine->toggleSpin($cid); break;
            case 'p': $engine->busy($cid, is_string($d['k'] ?? null) ? $d['k'] : 't'); break;
            case 'f': $engine->fuse($cid, (int) ($d['c'] ?? -1)); break;
            case 'x': $engine->setSupers($cid, is_array($d['s'] ?? null) ? $d['s'] : []); break;
        }
    }

    public function onClose(ConnectionInterface $conn): void
    {
        if (isset($this->ids[$conn])) {
            $cid = $this->ids[$conn];
            unset($this->lastHs[$cid]);
            if (isset($this->room[$cid])) {
                $this->engines[$this->room[$cid]]->leave($cid);
                unset($this->room[$cid]);
            }
            unset($this->ids[$conn]);
        }
    }

    public function onError(ConnectionInterface $conn, \Exception $e): void
    {
        $conn->close();
    }
}
