// Classement depuis le terminal :  npm run scores -- [limite=10] [pseudo]
import { existsSync } from 'node:fs';
import { Database } from './db';

const path = process.env.DIEP_DB || 'database.db';
if (!existsSync(path)) { console.error(`Aucune base trouvée (${path}). Lance d'abord le serveur.`); process.exit(1); }
const db = new Database(path);
const limit = /^\d+$/.test(process.argv[2] ?? '') ? Number(process.argv[2]) : 10;
const fmt = (t: number) => (t > 0 ? new Date(t * 1000).toLocaleString('fr-FR') : '-');

if (process.argv[3]) {
  const s = db.playerStats(process.argv[3]);
  if (!s) console.log(`Pseudo inconnu : ${process.argv[3]}`);
  else console.log(`${s.name} : ${s.games} parties, ${s.kills} éliminations, meilleur score ${s.best_score} (niveau ${s.best_level}, ${s.best_class}, le ${fmt(s.best_at)}), ${Math.floor(s.total_time / 60)} min de jeu`);
} else {
  console.log('== Meilleurs joueurs ==');
  db.highScores(limit).forEach((r, i) => console.log(`${String(i + 1).padStart(2)}. ${r.name.padEnd(15)} ${String(r.score).padStart(8)} pts  niv. ${String(r.level).padEnd(3)} ${r.class.padEnd(28)} ${fmt(r.at)}  (${r.games} parties)`));
  console.log('\n== Meilleures parties ==');
  db.topGames(limit).forEach((r, i) => console.log(`${String(i + 1).padStart(2)}. ${String(r.name).padEnd(15)} ${String(r.score).padStart(8)} pts  niv. ${r.level}  ${r.class}  ${r.duration}s  ${r.kills} kills  ${r.mode}`));
}
