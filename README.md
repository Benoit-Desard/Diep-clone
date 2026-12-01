# Diep.LAN 2.0

Jeu de tanks multijoueur pour réseau local. **Node.js 22+ / TypeScript**, WebSocket, SQLite intégré à Node.

## Lancer

```bash
npm install
npm start          # compile puis démarre le serveur
```

Le serveur affiche l'adresse à donner à tes amis (`http://192.168.x.x:8080`). Un seul port (HTTP + WebSocket),
donc rien d'autre à ouvrir que le pare-feu Windows sur le port 8080 au premier lancement.

| Commande | Rôle |
|---|---|
| `npm start` | build + serveur |
| `npm run typecheck` | vérification TypeScript |
| `npm run scores -- 10 [pseudo]` | classement dans le terminal |
| `npm run bots -- 30 ffa 20` | test de charge (30 bots, 20 s) |

Variables : `PORT` (8080), `DIEP_DB` (chemin de la base), `MAX_CONN`, `MAX_CONN_PER_IP`, `DIEP_PERF=1` (log du coût des ticks).

## Architecture

```
src/shared/   classes.ts (54 classes + fusion), stats.ts (formules + déplacement), proto.ts (binaire), consts.ts
src/server/   index.ts (HTTP+WS, boucle), db.ts, scores.ts, game/{world,weapons,entities,grid}.ts
src/client/   net.ts (prédiction, interpolation), draw.ts, ui.ts, input.ts, effects.ts, audio.ts, main.ts
```

Le code partagé est importé tel quel par le client ET le serveur : une seule définition des classes, de la fusion
(plus de duplication PHP/JS) et du déplacement (la prédiction rejoue exactement la formule du serveur).

## Ce qui a changé par rapport à la version PHP

- **Pas de simulation fixe** (30 Hz, `DT` constant) : toutes les durées sont déterministes.
- **Prédiction + réconciliation** du déplacement : le tank répond instantanément, la visée n'a aucun retard.
  Les autres entités sont interpolées (80 ms).
- **Snapshots binaires** filtrés par viewport : ~10-18 Ko/s par joueur.
- **Zéro allocation en régime stable** : grilles spatiales à tableaux réutilisés, retrait O(1) des polygones,
  interpolation client avec pool d'objets.
- **Sécurité** : limitation de débit (seau à jetons) par connexion, taille de message bornée, origine vérifiée,
  plafond de connexions par IP, protection contre le path traversal.
- **Pseudos protégés** : le premier navigateur (jeton aléatoire en localStorage) qui joue avec un pseudo le possède.
- Murs de base infranchissables (mode Équipes), tourelles solides.
- Classement et records servis depuis la mémoire (aucune requête SQL pendant le jeu), écriture par lots toutes les 2 s.
- Base SQLite existante conservée (migration automatique v1 -> v2).

## Changements de gameplay volontaires

- **Plus d'immunité pendant le choix de classe** (elle permettait d'être invulnérable ~67 % du temps).
  L'arbre s'ouvre avec `T` et ne met pas le jeu en pause.
- **Plus de cloisonnement par palier** : tout le monde partage la même arène.

- **Perte de focus = invulnérabilité** : si la fenêtre (ou l'onglet) perd le focus, le serveur rend le tank invulnérable,
  intangible et inactif (ni tir, ni tourelles, ni dégâts de contact, ni ciblage) jusqu'au retour. Une bulle bleue le signale aux autres.

## Limites connues

- Pas de compression delta des snapshots (inutile en LAN : ~10-18 Ko/s par joueur).
- Les recul de tir ne sont pas prédits côté client (légère correction lissée).
- Testé : simulation serveur (40 bots, ~1,5 ms/tick), protocole, sécurité, prédiction.
  Le rendu navigateur n'a pas pu être testé automatiquement.
