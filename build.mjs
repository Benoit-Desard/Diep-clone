// Bundle client (navigateur) et serveur (Node) avec esbuild : aucune dépendance TypeScript à l'exécution.
import { build } from 'esbuild';

const common = { bundle: true, sourcemap: true, legalComments: 'none' };
await Promise.all([
  build({ ...common, entryPoints: ['src/client/main.ts'], outfile: 'public/client.js',
    platform: 'browser', target: 'es2022', format: 'iife', minify: true }),
  build({ ...common, entryPoints: { server: 'src/server/index.ts', 'scores-cli': 'src/server/scores-cli.ts', bots: 'src/server/bots.ts' },
    outdir: 'dist', platform: 'node', target: 'node22', format: 'esm', packages: 'external' }),
]);
console.log('Build OK');
