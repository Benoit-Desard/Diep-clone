import { WORLD } from '../shared/consts';
import type { MeView } from '../shared/proto';

export const $ = <T extends HTMLElement = HTMLElement>(id: string): T => document.getElementById(id) as T;

/** État partagé du client (un seul objet : simple, sans magie). */
export const G = {
  ws: null as WebSocket | null,
  myId: 0, myTeam: 0, world: WORLD as number, mode: 'ffa' as 'ffa' | 'teams', selMode: 'ffa' as 'ffa' | 'teams',
  playing: false, autospin: false, autofire: false,
  bases: [] as number[][],
  me: null as MeView | null,
  names: new Map<number, { n: string; tm: number }>(),
  W: 0, H: 0, dpr: 1, scale: 0,
  mouse: { x: innerWidth / 2, y: innerHeight / 2 },
  /** Latence mesurée et âge du dernier snapshot (affichage de debug). */
  pingMs: 0, kbps: 0,
};

/** Jeton aléatoire stocké dans le navigateur : il prouve que le pseudo est bien à toi (aucun compte nécessaire). */
export function playerToken(): string {
  try {
    let t = localStorage.getItem('diep-token');
    if (!t || !/^[A-Za-z0-9_-]{8,64}$/.test(t)) {
      const a = crypto.getRandomValues(new Uint8Array(16));
      t = Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('diep-token', t);
    }
    return t;
  } catch { return 'anon' + Math.random().toString(36).slice(2, 12); }
}
