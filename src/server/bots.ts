// Bots de test de charge : npm run bots -- [nombre=20] [mode=ffa] [secondes=30]
import { WebSocket } from 'ws';
import { decodeUpdate, encodeInput, Writer } from '../shared/proto';

const N = Number(process.argv[2] || 20), MODE = process.argv[3] === 'teams' ? 'teams' : 'ffa', SECONDS = Number(process.argv[4] || 30);
const url = `ws://localhost:${process.env.PORT || 8080}`;
let bytes = 0, msgs = 0, deaths = 0, maxEnts = 0;

for (let i = 0; i < N; i++) {
  const ws = new WebSocket(url);
  const w = new Writer(64);
  let seq = 0, angle = Math.random() * 6, keys = 0, t = 0;
  ws.on('open', () => {
    ws.send(JSON.stringify({ t: 'j', n: `bot${i}`, m: MODE, k: `bottoken${String(i).padStart(4, '0')}` }));
    const iv = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return clearInterval(iv);
      if (t++ % 20 === 0) { angle = Math.random() * 6.28; keys = Math.floor(Math.random() * 16); }
      ws.send(encodeInput(w, { seq: ++seq, keys, angle, dist: 300, fire: true, rmb: false }));
      if (t % 30 === 0) ws.send(JSON.stringify({ t: 's', i: Math.floor(Math.random() * 8) }));
    }, 1000 / 30);
  });
  ws.on('message', (data: Buffer, isBinary) => {
    bytes += data.length; msgs++;
    if (isBinary) { const u = decodeUpdate(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer); if (u) maxEnts = Math.max(maxEnts, u.ents.length); }
    else { try { if (JSON.parse(data.toString()).t === 'd') { deaths++; ws.send(JSON.stringify({ t: 'j', n: `bot${i}`, m: MODE, k: `bottoken${String(i).padStart(4, '0')}` })); } } catch { /* ignoré */ } }
  });
  ws.on('error', (e) => console.error('bot', i, e.message));
}
setTimeout(() => {
  console.log(`${N} bots, ${SECONDS}s : ${(bytes / SECONDS / 1024).toFixed(0)} Ko/s au total (${(bytes / SECONDS / N / 1024).toFixed(1)} Ko/s par joueur), ${msgs} messages, ${deaths} morts, max ${maxEnts} entités visibles`);
  process.exit(0);
}, SECONDS * 1000);
