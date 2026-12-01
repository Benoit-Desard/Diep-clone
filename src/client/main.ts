import { T, TICK_RATE, VIEW_H, VIEW_W } from '../shared/consts';
import { classOf } from '../shared/classes';
import { drawMinimap, renderScene, RenderEnt } from './draw';
import { stepEffects } from './effects';
import { readInput, rmbHeld, syncAway } from './input';
import { connect, pred, sample, sendInput, smoothError } from './net';
import { $, G } from './state';
import { updateNetInfo } from './ui';

const STEP_MS = 1000 / TICK_RATE;
const canvas = $<HTMLCanvasElement>('game'), ctx = canvas.getContext('2d', { alpha: false })!;
const mm = $<HTMLCanvasElement>('minimap'), mctx = mm.getContext('2d')!;
const cam = { x: 2000, y: 2000 };
let acc = 0, last = performance.now(), zoomOff = 0, lastInfo = 0;

function resize(): void {
  G.dpr = Math.min(window.devicePixelRatio || 1, 2);
  G.W = innerWidth; G.H = innerHeight;
  canvas.width = Math.round(G.W * G.dpr);
  canvas.height = Math.round(G.H * G.dpr);
}
addEventListener('resize', resize);
resize();

function frame(now: number): void {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
  last = now;
  stepEffects(dt);
  smoothError(dt);

  syncAway();

  // Entrées à pas FIXE (30 Hz), indépendant du framerate : même cadence que la simulation serveur
  if (G.playing) {
    acc = Math.min(acc + dt * 1000, STEP_MS * 3);
    while (acc >= STEP_MS) { sendInput(readInput()); acc -= STEP_MS; }
  } else acc = 0;

  const ents = G.playing ? sample(now) : sample(now) ?? null;
  let me: RenderEnt | null = null;
  if (ents && G.me) {
    for (const e of ents) if (e.t === T.Tank && e.i === G.myId) { me = e; break; }
  }
  const cls = G.me ? classOf(G.me.c, G.me.c2) : null;
  const ang = Math.atan2(G.mouse.y - G.H / 2, G.mouse.x - G.W / 2);

  if (me && pred.ready) {                              // le tank du joueur vient de la PRÉDICTION, pas du réseau : contrôle instantané
    me.x = pred.x + pred.errX; me.y = pred.y + pred.errY;
    me.vx = pred.vx; me.vy = pred.vy; me.sp = Math.hypot(pred.vx, pred.vy);
    if (!G.autospin) me.a = ang;                       // visée sans latence
  }
  // Caméra : suit le joueur ; le Predator décale la vue vers le curseur quand on maintient le clic droit
  const wantZoom = !!(cls && cls.zm && rmbHeld());
  const zt = wantZoom ? Math.min(Math.hypot(G.mouse.x - G.W / 2, G.mouse.y - G.H / 2) / (G.scale || 1), 900) * 0.9 : 0;
  zoomOff += (zt - zoomOff) * 0.15;
  if (me) { cam.x = me.x + Math.cos(ang) * zoomOff; cam.y = me.y + Math.sin(ang) * zoomOff; }

  const target = Math.max(G.W / VIEW_W, G.H / VIEW_H) / (cls ? cls.fov : 1);
  G.scale = G.scale === 0 ? target : G.scale + (target - G.scale) * 0.1;
  const vw = G.W / G.scale, vh = G.H / G.scale;

  renderScene(ctx, ents ?? [], me, cam, now, vw, vh);
  if (G.playing && ents) {
    drawMinimap(mctx, mm.width, ents, cam.x, cam.y, vw, vh);
    if (now - lastInfo > 500) { lastInfo = now; updateNetInfo(ents.length); }
  }
}

connect();
requestAnimationFrame(frame);
