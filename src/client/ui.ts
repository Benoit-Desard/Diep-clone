import { STAT_NAMES } from '../shared/consts';
import { CLASSES, classOf } from '../shared/classes';
import type { MeView, UpdateMsg } from '../shared/proto';
import { canFuse, canPickSupers, choicesFor, statMax, XP_TABLE } from '../shared/stats';
import { Sfx } from './audio';
import { BLUE, paintTank } from './draw';
import { hooks, send } from './net';
import { $, G, playerToken } from './state';

const STAT_COLORS = ['#e5ad8e', '#e664e6', '#9a6df0', '#6d9bf0', '#f0e65f', '#f06d6d', '#8fe05c', '#5fe0e0'];
const BRANCH_COLORS = ['#ffe58a', '#aef5a8', '#ff9a9a', '#9ff3f3', '#c4a8ff', '#9ec3ff'];

const hud = $('hud'), menu = $('menu'), nameInput = $<HTMLInputElement>('nameInput'), playBtn = $<HTMLButtonElement>('playBtn');
const statusEl = $('status'), menuInfo = $('menuInfo'), lbList = $('lbList'), teamScore = $('teamScore');
const skillsEl = $('skills'), skillPts = $('skillPts'), xpFill = $('xpFill'), levelInfo = $('levelInfo'), scoreText = $('scoreText');
const evoBtn = $('evoBtn'), superBtn = $('superBtn'), toastEl = $('toast');
const superPanel = $('superPanel'), superGrid = $('superGrid'), superCount = $('superCount'), superOk = $<HTMLButtonElement>('superOk');
const treeEl = $('tree'), treeCanvas = $<HTMLCanvasElement>('treeCanvas'), tctx = treeCanvas.getContext('2d')!, treeTip = $('treeTip'), treeMsg = $('treeMsg');
const hsList = $('hsList'), hsMine = $('hsMine'), netInfo = $('netInfo');

/** Données dérivées du snapshot (calculées avec le code partagé : aucune duplication de règles côté client). */
const D = { cc: [] as number[], fu: false, ss: false, mx: [0, 0, 0, 0, 0, 0, 0, 0] };
let toastTimer = 0;

export function toast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.add('hidden'), 2600);
}

// ==================================================================== menu et classement historique
export const requestHs = (): void => send({ t: 'hs', n: nameInput.value.trim() });

function play(): void {
  const name = nameInput.value.trim();
  try { localStorage.setItem('diep-name', name); localStorage.setItem('diep-mode', G.selMode); } catch { /* ignoré */ }
  Sfx.init();
  statusEl.classList.remove('err');
  send({ t: 'j', n: name, m: G.selMode, k: playerToken() });
}
playBtn.addEventListener('click', play);
nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !playBtn.disabled) play(); });
document.querySelectorAll<HTMLElement>('.mode').forEach((b) => b.addEventListener('click', () => {
  G.selMode = b.dataset.mode === 'teams' ? 'teams' : 'ffa';
  document.querySelectorAll('.mode').forEach((x) => x.classList.toggle('on', x === b));
}));
try {
  nameInput.value = localStorage.getItem('diep-name') || '';
  if (localStorage.getItem('diep-mode') === 'teams') document.querySelector<HTMLElement>('.mode[data-mode="teams"]')!.click();
} catch { /* ignoré */ }
setInterval(() => { if (!G.playing) requestHs(); }, 5000);

hooks.onHs = (m: { top: [string, number, number, string, number][]; off?: number; pb?: { score: number; level: number; class: string; games: number } }) => {
  hsList.textContent = '';
  const mine = nameInput.value.trim().toLowerCase();
  if (!m.top.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = m.off ? 'Sauvegarde des scores désactivée sur ce serveur' : 'Aucun score pour le moment';
    hsList.appendChild(li);
  }
  for (const [name, score, level, cls, at] of m.top) {
    const li = document.createElement('li');
    li.textContent = `${name} — ${score} · niv. ${level} · ${cls}`;
    li.title = new Date(at * 1000).toLocaleDateString('fr-FR');
    if (mine && name.toLowerCase() === mine) li.className = 'me';
    hsList.appendChild(li);
  }
  hsMine.textContent = m.pb ? `Ton record : ${m.pb.score} (niv. ${m.pb.level}, ${m.pb.class}) · ${m.pb.games} partie(s)` : '';
};
hooks.onOpen = () => { statusEl.textContent = 'Connecté au serveur'; statusEl.classList.remove('err'); playBtn.disabled = false; requestHs(); };
hooks.onError = (msg) => { statusEl.textContent = msg; statusEl.classList.add('err'); };
hooks.onClose = () => {
  playBtn.disabled = true; hud.classList.add('hidden'); closeTree(); closeSuper(); menu.classList.remove('hidden');
  menuInfo.textContent = ''; statusEl.textContent = 'Connexion perdue, nouvelle tentative…';
};
hooks.onSpawn = () => {
  menu.classList.add('hidden'); hud.classList.remove('hidden');
  teamScore.classList.toggle('hidden', G.mode !== 'teams');
  hudSig = ''; layoutTree(); Sfx.init();
};
hooks.onDeath = (m) => {
  Sfx.death(); closeTree(); closeSuper(); hud.classList.add('hidden');
  menuInfo.textContent = `Détruit par ${m.k || 'un polygone'} · niveau ${m.l} · score ${m.s}`;
  playBtn.textContent = 'Rejouer'; menu.classList.remove('hidden');
  requestHs();
  setTimeout(requestHs, 2600);        // le serveur enregistre les parties par lots (toutes les 2 s)
};

// ==================================================================== HUD
const skillRows: { row: HTMLElement; pips: HTMLElement[]; lbl: HTMLElement }[] = [];
STAT_NAMES.forEach((name, i) => {
  const row = document.createElement('div');
  row.className = 'skill';
  row.style.setProperty('--c', STAT_COLORS[i]);
  const lbl = document.createElement('span'); lbl.className = 'lbl'; lbl.textContent = name;
  const pips = document.createElement('div'); pips.className = 'pips';
  const pipEls: HTMLElement[] = [];
  for (let j = 0; j < 14; j++) { const p = document.createElement('span'); p.className = 'pip'; pips.appendChild(p); pipEls.push(p); }   // 10 (Smasher) + 4 crans
  const key = document.createElement('span'); key.className = 'key'; key.textContent = String(i + 1);
  row.append(lbl, pips, key);
  row.addEventListener('click', () => send({ t: 's', i }));
  skillsEl.appendChild(row);
  skillRows.push({ row, pips: pipEls, lbl });
});

let hudSig = '';
function updateHud(m: MeView): void {
  const cls = classOf(m.c, m.c2);
  D.cc = m.c2 >= 0 ? [] : choicesFor(m.c, m.lv);
  D.fu = canFuse(m.lv, m.c, m.c2);
  D.ss = canPickSupers(m.c, m.sp);
  D.mx = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => statMax(cls, m.sp, i));
  const sig = [m.lv, m.xp, m.pt, m.st.join(), D.mx.join(), m.c, m.c2, m.dr, m.sp.join(), D.cc.join()].join('|');
  if (sig === hudSig) return;
  hudSig = sig;

  const lo = XP_TABLE[m.lv], nx = XP_TABLE[m.lv + 1] ?? lo, span = nx - lo;
  xpFill.style.width = `${((span > 0 ? Math.min(1, Math.max(0, (m.xp - lo) / span)) : 1) * 100).toFixed(1)}%`;
  levelInfo.textContent = `Niveau ${m.lv} ${cls.n}` + (cls.dc > 0 ? ` · Drones ${m.dr}` : '');
  scoreText.textContent = `Score : ${m.xp}`;
  skillsEl.classList.toggle('has-points', m.pt > 0);
  skillPts.textContent = m.pt > 0 ? `Points disponibles : ${m.pt}` : '';
  skillRows.forEach((r, i) => {
    const max = D.mx[i], isSuper = m.sp.includes(i), base = max - (isSuper ? 4 : 0);
    r.pips.forEach((p, j) => {
      p.style.display = j < max ? '' : 'none';
      p.classList.toggle('on', j < m.st[i]);
      p.classList.toggle('sup', j >= base);            // crans bonus (or)
    });
    r.row.classList.toggle('maxed', m.st[i] >= max);
    r.row.classList.toggle('locked', max === 0);
    r.row.classList.toggle('super', isSuper);
    r.lbl.textContent = STAT_NAMES[i] + (isSuper ? ' ★' : '');
    r.row.title = max === 0 ? 'Verrouillé pour cette classe' : isSuper ? 'Super-compétence : +4 crans' : '';
  });
  evoBtn.classList.toggle('hidden', !D.cc.length && !D.fu);
  evoBtn.textContent = D.fu ? 'Fusion de classe disponible · T' : 'Évolution disponible · T';
  superBtn.classList.toggle('hidden', !D.ss);
  if (!D.ss) closeSuper(); else if (!superPanel.classList.contains('hidden')) refreshSuper();
  if (!treeEl.classList.contains('hidden')) drawTree();
}

hooks.onMe = (m, pm) => {
  const prevCc = D.cc.length > 0, prevFu = D.fu, prevSs = D.ss;
  updateHud(m);
  if (!pm) return;
  if (m.lv > pm.lv) { Sfx.levelUp(); toast(`Niveau ${m.lv}`); }
  if (m.c !== pm.c || m.c2 !== pm.c2) { Sfx.evolve(); toast(`Évolution : ${classOf(m.c, m.c2).n}`); closeTree(); }
  if (D.cc.length && !prevCc) { toast('Évolution disponible ! Appuie sur T'); Sfx.evolve(); }
  if (D.fu && !prevFu) { toast('Niveau 100 ! Fusionne une seconde classe (T)'); Sfx.evolve(); }
  if (D.ss && !prevSs) { toast('Spécialisation finale disponible ! (Y)'); Sfx.evolve(); }
};

hooks.onLeaderboard = (lb: NonNullable<UpdateMsg['lb']>, teams) => {
  lbList.textContent = '';
  for (const e of lb) {
    const li = document.createElement('li');
    li.textContent = `${G.names.get(e.id)?.n ?? '?'} — ${e.xp}`;
    li.className = (e.id === G.myId ? 'me ' : '') + (e.tm ? `t${e.tm}` : '');
    lbList.appendChild(li);
  }
  if (teams) { $('tsBlue').textContent = `Bleu ${teams[0]}`; $('tsRed').textContent = `Rouge ${teams[1]}`; }
};

export function updateNetInfo(entCount: number): void {
  netInfo.textContent = `${G.kbps.toFixed(1)} Ko/s · ${entCount} entités`;
}

// ==================================================================== spécialisation finale (3 super-compétences)
const superSel = new Set<number>();
const superBtns = STAT_NAMES.map((name, i) => {
  const b = document.createElement('button');
  b.type = 'button'; b.textContent = `${i + 1}. ${name}`; b.style.setProperty('--c', STAT_COLORS[i]);
  b.addEventListener('click', () => {
    if (superSel.has(i)) superSel.delete(i); else if (superSel.size < 3) superSel.add(i);
    refreshSuper();
  });
  superGrid.appendChild(b);
  return b;
});
function refreshSuper(): void {
  superBtns.forEach((b, i) => { b.classList.toggle('on', superSel.has(i)); b.disabled = D.mx[i] === 0; });
  superCount.textContent = `${superSel.size} / 3 choisies`;
  superOk.disabled = superSel.size !== 3;
}
function openSuper(): void { if (!D.ss) return; refreshSuper(); superPanel.classList.remove('hidden'); }
export function closeSuper(): void { superPanel.classList.add('hidden'); }
export function toggleSuper(): void { if (superPanel.classList.contains('hidden')) openSuper(); else closeSuper(); }
superOk.addEventListener('click', () => {
  if (superSel.size !== 3) return;
  send({ t: 'x', s: [...superSel] });
  superSel.clear(); closeSuper(); toast('Spécialisation enregistrée ★');
});
$('superClose').addEventListener('click', closeSuper);
superBtn.addEventListener('click', openSuper);

// ==================================================================== arbre d'évolution circulaire
interface TreeNode { id: number; tier: number; a0: number; a1: number; color: string; parent: TreeNode | null }
const TREE = { size: 760, bands: [0, 62, 152, 256, 366], nodes: [] as TreeNode[], hover: -1 };
const tierOf = (lv: number) => (lv <= 1 ? 0 : lv <= 15 ? 1 : lv <= 30 ? 2 : 3);

/** Place chaque classe sur un anneau (palier) et un secteur angulaire proportionnel à ses descendants. */
function layoutTree(): void {
  TREE.nodes = [];
  const leaves = (id: number): number => { const up = CLASSES[id].up; return up.length ? up.reduce((s, c) => s + leaves(c), 0) : 1; };
  const place = (id: number, a0: number, a1: number, color: string, parent: TreeNode): void => {
    const node: TreeNode = { id, tier: tierOf(CLASSES[id].lv), a0, a1, color, parent };
    TREE.nodes.push(node);
    const up = CLASSES[id].up, total = up.reduce((s, c) => s + leaves(c), 0);
    let a = a0;
    for (const c of up) { const w = ((a1 - a0) * leaves(c)) / total; place(c, a, a + w, color, node); a += w; }
  };
  const root: TreeNode = { id: 0, tier: 0, a0: 0, a1: Math.PI * 2, color: '#ffffff', parent: null };
  TREE.nodes.push(root);
  const up = CLASSES[0].up, total = up.reduce((s, c) => s + leaves(c), 0);
  let a = -Math.PI / 2;
  up.forEach((c, i) => { const w = (Math.PI * 2 * leaves(c)) / total; place(c, a, a + w, BRANCH_COLORS[i % BRANCH_COLORS.length], root); a += w; });
}

function relatives(cur: number): { down: Set<number>; up: Set<number> } {
  const down = new Set<number>(), up = new Set<number>();
  const walkDown = (id: number): void => CLASSES[id].up.forEach((c) => { if (!down.has(c)) { down.add(c); walkDown(c); } });
  const walkUp = (id: number): void => CLASSES[id].from.forEach((p) => { if (!up.has(p)) { up.add(p); walkUp(p); } });
  walkDown(cur); walkUp(cur);
  return { down, up };
}

const isAvail = (n: TreeNode): boolean => {
  const m = G.me;
  if (!m) return false;
  if (D.fu) return n.tier > 0 && n.id !== m.c;                          // fusion : toutes les classes sont éligibles
  return D.cc.includes(n.id) && !!n.parent && n.parent.id === m.c;
};

function drawTree(): void {
  const m = G.me;
  const S = TREE.size, cx = S / 2, cy = S / 2, B = TREE.bands;
  const cur = m ? m.c : 0, c2 = m ? m.c2 : -1, rel = relatives(cur);
  treeMsg.textContent = D.fu ? 'Niveau 100 : choisis une seconde classe à fusionner avec la tienne (définitif).' : '';
  treeMsg.classList.toggle('hidden', !D.fu);
  tctx.setTransform(1, 0, 0, 1, 0, 0);
  tctx.clearRect(0, 0, S, S);
  tctx.fillStyle = '#f1f1f1'; tctx.fillRect(0, 0, S, S);
  tctx.lineJoin = 'round';

  TREE.nodes.forEach((n, idx) => {
    const r0 = B[n.tier], r1 = B[n.tier + 1];
    const isCur = (n.id === cur && (n.parent === null || n.parent.id !== cur)) || n.id === c2;
    const avail = isAvail(n);
    const dim = !D.fu && !isCur && !avail && !rel.down.has(n.id) && !rel.up.has(n.id) && n.id !== cur;
    tctx.globalAlpha = dim ? 0.45 : 1;
    if (n.tier > 0) {
      tctx.beginPath(); tctx.arc(cx, cy, r1, n.a0, n.a1); tctx.arc(cx, cy, r0, n.a1, n.a0, true); tctx.closePath();
      tctx.fillStyle = n.color; tctx.fill();
      tctx.lineWidth = avail || isCur || idx === TREE.hover ? 4 : 1.5;
      tctx.strokeStyle = avail ? (D.fu ? '#9c27b0' : '#ff8a00') : isCur ? '#0085a8' : idx === TREE.hover ? '#222' : '#555';
      tctx.stroke();
    } else {
      tctx.beginPath(); tctx.arc(cx, cy, r1, 0, Math.PI * 2); tctx.fillStyle = '#ffffff'; tctx.fill();
      tctx.lineWidth = 2; tctx.strokeStyle = '#555'; tctx.stroke();
    }
    tctx.globalAlpha = dim ? 0.55 : 1;
    const am = (n.a0 + n.a1) / 2, rm = n.tier === 0 ? 0 : (r0 + r1) / 2, arc = rm * (n.a1 - n.a0);
    const ir = n.tier === 0 ? 20 : Math.max(7, Math.min(15, arc / 3.2, (r1 - r0) / 3.2));
    paintTank(tctx, cx + Math.cos(am) * rm, cy + Math.sin(am) * rm, ir, 0, CLASSES[n.id], BLUE, {});
    tctx.globalAlpha = 1;
  });
}

function treeHit(ev: MouseEvent): number {
  const rect = treeCanvas.getBoundingClientRect(), S = TREE.size;
  const x = ((ev.clientX - rect.left) / rect.width) * S - S / 2, y = ((ev.clientY - rect.top) / rect.height) * S - S / 2;
  const r = Math.hypot(x, y), a = Math.atan2(y, x);
  for (let i = 0; i < TREE.nodes.length; i++) {
    const n = TREE.nodes[i];
    if (n.tier === 0) { if (r <= TREE.bands[1]) return i; continue; }
    if (r < TREE.bands[n.tier] || r > TREE.bands[n.tier + 1]) continue;
    let aa = a;                                          // normalise l'angle dans [a0, a0 + 2π)
    while (aa < n.a0) aa += Math.PI * 2;
    while (aa >= n.a0 + Math.PI * 2) aa -= Math.PI * 2;
    if (aa <= n.a1) return i;
  }
  return -1;
}

treeCanvas.addEventListener('mousemove', (ev) => {
  const i = treeHit(ev);
  if (i !== TREE.hover) { TREE.hover = i; drawTree(); }
  if (i < 0) { treeTip.classList.add('hidden'); return; }
  const n = TREE.nodes[i], c = CLASSES[n.id], from = c.from.map((p) => CLASSES[p].n).join(', ');
  treeTip.textContent = '';
  const b = document.createElement('b'); b.textContent = c.n;
  const lv = document.createElement('div'); lv.textContent = `Niveau ${c.lv}` + (from ? ` · depuis ${from}` : '');
  const ds = document.createElement('div'); ds.textContent = c.ds;
  treeTip.append(b, lv, ds);
  if (isAvail(n) && G.me) {
    const em = document.createElement('em');
    em.textContent = D.fu ? `Clique pour fusionner avec ${CLASSES[G.me.c].n}` : 'Clique pour évoluer';
    treeTip.appendChild(em);
  }
  treeTip.classList.remove('hidden');
});
treeCanvas.addEventListener('mouseleave', () => { TREE.hover = -1; treeTip.classList.add('hidden'); drawTree(); });
treeCanvas.addEventListener('click', (ev) => {
  const i = treeHit(ev);
  if (i < 0) return;
  const n = TREE.nodes[i];
  if (!isAvail(n)) return;
  send({ t: D.fu ? 'f' : 'c', c: n.id });
});

function openTree(): void { if (!G.me) return; treeEl.classList.remove('hidden'); drawTree(); }
export function closeTree(): void { treeEl.classList.add('hidden'); treeTip.classList.add('hidden'); }
export function toggleTree(): void { if (treeEl.classList.contains('hidden')) openTree(); else closeTree(); }
$('treeClose').addEventListener('click', closeTree);
evoBtn.addEventListener('click', openTree);
