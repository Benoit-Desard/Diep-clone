import { createServer, IncomingMessage } from 'node:http';
import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer, RawData } from 'ws';
import { NAME_MAX, TICK_RATE } from '../shared/consts';
import { decodeInput } from '../shared/proto';
import { Database } from './db';
import { ScoreService } from './scores';
import { World } from './game/world';

const PORT = Number(process.env.PORT || process.env.WS_PORT || 8080);
const MAX_CONN = Number(process.env.MAX_CONN || 64);
const MAX_CONN_PER_IP = Number(process.env.MAX_CONN_PER_IP || 8);
const PUBLIC_DIR = resolve(fileURLToPath(new URL('../public', import.meta.url)));

// ------------------------------------------------------------------ persistance (jamais bloquante pour le jeu)
let scores: ScoreService | null = null;
try {
  const db = new Database(process.env.DIEP_DB || resolve('database.db'));
  scores = new ScoreService(db);
  console.log(`Base SQLite : ${db.path} (journal ${db.journalMode}, ${scores.topCount} score(s) au classement)`);
} catch (e) {
  console.error('[db] persistance désactivée :', (e as Error).message);
}
const worlds: Record<'ffa' | 'teams', World> = {
  ffa: new World('ffa', (g, token) => scores?.record(g, token)),
  teams: new World('teams', (g, token) => scores?.record(g, token)),
};

// ------------------------------------------------------------------ HTTP statique (même port que le WebSocket)
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.map': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};
const http = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    const rel = normalize(decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname));
    const file = join(PUBLIC_DIR, rel);
    if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + sep)) { res.writeHead(403).end(); return; }   // anti path traversal
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Introuvable');
  }
});

// ------------------------------------------------------------------ WebSocket
/** Seau à jetons : `rate` messages/s en moyenne, rafales jusqu'à `burst`. */
class Bucket {
  private tokens: number;
  private last = performance.now();
  constructor(private rate: number, private burst: number) { this.tokens = burst; }
  take(): boolean {
    const now = performance.now();
    this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.rate);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens -= 1;
    return true;
  }
}

interface Client {
  cid: number; ws: WebSocket; ip: string; room: 'ffa' | 'teams' | null; token: string;
  inputs: Bucket; texts: Bucket; lastHs: number; strikes: number;
}
const clients = new Map<WebSocket, Client>();
const perIp = new Map<string, number>();
let nextCid = 0;

const wss = new WebSocketServer({
  server: http, maxPayload: 512, perMessageDeflate: false,
  verifyClient: ({ req, origin }: { req: IncomingMessage; origin: string }) => {
    if (clients.size >= MAX_CONN) return false;
    if (!origin) return true;                                     // clients non navigateur (bots de test)
    try { return new URL(origin).host === req.headers.host; } catch { return false; }   // même origine uniquement
  },
});

const cleanName = (s: unknown): string =>
  typeof s === 'string' ? s.replace(/[\u0000-\u001F\u007F\u200B-\u200F\u2028-\u202E]/g, '').trim().slice(0, NAME_MAX) : '';

wss.on('connection', (ws, req) => {
  const ip = req.socket.remoteAddress ?? '?';
  const n = (perIp.get(ip) ?? 0) + 1;
  if (n > MAX_CONN_PER_IP) { ws.close(1013, 'trop de connexions'); return; }
  perIp.set(ip, n);
  ws.binaryType = 'nodebuffer';
  const c: Client = { cid: ++nextCid, ws, ip, room: null, token: '', inputs: new Bucket(45, 70), texts: new Bucket(15, 30), lastHs: 0, strikes: 0 };
  clients.set(ws, c);

  const conn = {
    send(data: string | Uint8Array) {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (typeof data !== 'string' && ws.bufferedAmount > 512 * 1024) return;   // client trop lent : on saute des snapshots
      ws.send(data);
    },
  };

  ws.on('message', (raw: RawData, isBinary: boolean) => {
    const bucket = isBinary ? c.inputs : c.texts;
    if (!bucket.take()) { if (++c.strikes > 300) ws.close(1008, 'spam'); return; }
    if (isBinary) {
      const msg = decodeInput(raw as Buffer);
      if (msg && c.room) worlds[c.room].input(c.cid, msg);
      return;
    }
    let d: Record<string, unknown>;
    try { d = JSON.parse(raw.toString()); } catch { return; }
    if (!d || typeof d !== 'object') return;

    switch (d.t) {
      case 'hs': {                                                // classement servi depuis le cache mémoire (1/s max)
        const now = performance.now();
        if (now - c.lastHs < 1000) return;
        c.lastHs = now;
        conn.send(scores ? scores.payload(cleanName(d.n)) : '{"t":"hs","top":[],"off":1}');
        return;
      }
      case 'j': {
        const mode = d.m === 'teams' ? 'teams' : 'ffa';
        const token = typeof d.k === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(d.k) ? d.k : '';
        let name = cleanName(d.n) || `Tank${c.cid}`;
        if (scores) {
          if (!token) { conn.send(JSON.stringify({ t: 'err', m: 'Client invalide' })); return; }
          if (!scores.claim(name, token)) { conn.send(JSON.stringify({ t: 'err', m: `Le pseudo « ${name} » appartient à un autre joueur` })); return; }
        }
        if (c.room && c.room !== mode) worlds[c.room].leave(c.cid);
        c.room = mode; c.token = token;
        if (!worlds[mode].join(c.cid, conn, name, token)) return;  // déjà en vie : ignoré
        return;
      }
    }
    const world = c.room ? worlds[c.room] : null;
    if (!world) return;
    switch (d.t) {
      case 's': world.upgrade(c.cid, Number(d.i)); break;
      case 'c': world.evolve(c.cid, Number(d.c)); break;
      case 'z': world.toggleSpin(c.cid); break;
      case 'w': world.setAway(c.cid, d.v === 1 || d.v === true); break;
      case 'f': world.fuse(c.cid, Number(d.c)); break;
      case 'x': world.setSupers(c.cid, d.s); break;
    }
  });

  const close = () => {
    if (!clients.delete(ws)) return;
    if (c.room) worlds[c.room].leave(c.cid);
    const left = (perIp.get(ip) ?? 1) - 1;
    if (left <= 0) perIp.delete(ip); else perIp.set(ip, left);
  };
  ws.on('close', close);
  ws.on('error', close);
});

// ------------------------------------------------------------------ boucle de jeu : pas fixe, rattrapage borné, pas de dérive
const STEP_MS = 1000 / TICK_RATE;
let nextAt = performance.now();
let stat = { n: 0, sum: 0, max: 0 };
function loop(): void {
  const now = performance.now();
  let steps = 0;
  while (now >= nextAt && steps < 3) {
    const t0 = performance.now();
    for (const [mode, w] of Object.entries(worlds)) {
      try { w.tick(); } catch (e) { console.error(`[tick ${mode}]`, e); }
    }
    const ms = performance.now() - t0;
    stat.n++; stat.sum += ms; stat.max = Math.max(stat.max, ms);
    nextAt += STEP_MS;
    steps++;
  }
  if (now >= nextAt) nextAt = now + STEP_MS;                       // trop en retard : on abandonne le rattrapage
  setTimeout(loop, Math.max(0, nextAt - performance.now()));
}
setInterval(() => {
  if (stat.n > 0 && (process.env.DIEP_PERF || stat.max > 25 || stat.sum / stat.n > 15)) {
    console.warn(`[perf] tick moyen ${(stat.sum / stat.n).toFixed(1)} ms, max ${stat.max.toFixed(1)} ms (budget ${STEP_MS.toFixed(0)} ms)`);
  }
  stat = { n: 0, sum: 0, max: 0 };
}, 10_000).unref();

// écriture groupée des parties terminées : toutes les 2 s, en UNE transaction
if (scores) setInterval(() => scores!.flush(), 2000).unref();

let stopping = false;
function shutdown(): void {
  if (stopping) return;
  stopping = true;
  console.log('\nArrêt : sauvegarde des scores...');
  for (const w of Object.values(worlds)) for (const cid of [...w.players.keys()]) w.leave(cid);   // les parties en cours sont enregistrées
  scores?.flush(Number.MAX_SAFE_INTEGER);
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

http.listen(PORT, '0.0.0.0', () => {
  console.log(`Diep.LAN : http://localhost:${PORT} - salles FFA + Équipes - ${TICK_RATE} Hz`);
  for (const list of Object.values(networkInterfaces())) {
    for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal) console.log(`  Amis sur le réseau local : http://${i.address}:${PORT}`);
  }
  loop();
});
