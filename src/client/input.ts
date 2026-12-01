import type { InputMsg } from '../shared/proto';
import { Sfx } from './audio';
import { send } from './net';
import { $, G } from './state';
import { closeSuper, closeTree, toast, toggleSuper, toggleTree } from './ui';

const KEYMAP: Record<string, number> = {
  KeyW: 1, ArrowUp: 1,       // KeyW = touche Z sur un clavier AZERTY
  KeyS: 2, ArrowDown: 2,
  KeyA: 4, ArrowLeft: 4,     // KeyA = touche Q sur un clavier AZERTY
  KeyD: 8, ArrowRight: 8,
};
const held = new Set<string>();
const btn = { left: false, right: false, space: false, shift: false };
const canvas = $<HTMLCanvasElement>('game');

export const rmbHeld = (): boolean => btn.right || btn.shift;

function releaseAll(): void { held.clear(); btn.left = btn.right = btn.space = btn.shift = false; }
export { releaseAll };

addEventListener('keydown', (e) => {
  if (!G.playing || (e.target instanceof HTMLInputElement)) return;
  if (e.code in KEYMAP || e.code === 'Space') e.preventDefault();
  if (e.code in KEYMAP) held.add(e.code);
  else if (e.code === 'Space') btn.space = true;
  else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') btn.shift = true;
  else if (e.code === 'KeyT') toggleTree();
  else if (e.code === 'KeyY') toggleSuper();
  else if (e.code === 'Escape') { closeTree(); closeSuper(); }
  else if (e.code === 'KeyM') toast(Sfx.toggle() ? 'Son coupé' : 'Son activé');
  else if (e.code === 'KeyC') { G.autospin = !G.autospin; send({ t: 'z' }); toast('Rotation automatique'); }
  else if (e.code === 'KeyE') { G.autofire = !G.autofire; toast(G.autofire ? 'Tir automatique activé' : 'Tir automatique désactivé'); }
  else {
    const d = /^(?:Digit|Numpad)([1-8])$/.exec(e.code);
    if (d) send({ t: 's', i: Number(d[1]) - 1 });
  }
});
addEventListener('keyup', (e) => {
  held.delete(e.code);
  if (e.code === 'Space') btn.space = false;
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') btn.shift = false;
});
// Perte de focus (alt-tab, autre fenêtre, onglet masqué) : le serveur rend le tank invulnérable jusqu'au retour
let awaySent = false, awayFor = 0;
export function syncAway(): void {
  if (!G.playing) return;
  if (awayFor !== G.myId) { awayFor = G.myId; awaySent = false; }   // nouvelle partie : l'état du serveur est repartie de zéro
  const away = document.hidden || !document.hasFocus();
  if (away !== awaySent) { awaySent = away; send({ t: 'w', v: away ? 1 : 0 }); }
}
addEventListener('blur', () => { releaseAll(); syncAway(); });
addEventListener('focus', syncAway);
document.addEventListener('visibilitychange', syncAway);
addEventListener('mousemove', (e) => { G.mouse.x = e.clientX; G.mouse.y = e.clientY; });
addEventListener('mousedown', (e) => {
  if (e.target !== canvas) return;
  if (e.button === 0) btn.left = true; else if (e.button === 2) btn.right = true;
});
addEventListener('mouseup', (e) => { if (e.button === 0) btn.left = false; else if (e.button === 2) btn.right = false; });
addEventListener('contextmenu', (e) => { if (e.target === canvas) e.preventDefault(); });

/** Entrée du pas courant (touches, direction et distance du curseur en unités monde, tir). */
export function readInput(): Omit<InputMsg, 'seq'> {
  let keys = 0;
  for (const c of held) keys |= KEYMAP[c] || 0;
  const dx = G.mouse.x - G.W / 2, dy = G.mouse.y - G.H / 2;
  return {
    keys, angle: Math.atan2(dy, dx), dist: Math.hypot(dx, dy) / (G.scale || 1),
    fire: btn.left || btn.space || G.autofire, rmb: btn.right || btn.shift,
  };
}
