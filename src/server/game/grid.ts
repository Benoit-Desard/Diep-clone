import { CELL, COLS, WORLD } from '../../shared/consts';
import { Shape } from './entities';

export const cellIndex = (x: number, y: number): number =>
  Math.min(COLS - 1, Math.max(0, (y / CELL) | 0)) * COLS + Math.min(COLS - 1, Math.max(0, (x / CELL) | 0));

/** Grille reconstruite à chaque tick (joueurs, drones, balles). Tableaux réutilisés : aucune allocation en régime stable. */
export class DynGrid<T extends { x: number; y: number }> {
  private cells: T[][] = Array.from({ length: COLS * COLS }, () => []);
  private touched: number[] = [];
  clear(): void {
    for (const i of this.touched) this.cells[i].length = 0;
    this.touched.length = 0;
  }
  insert(e: T): void {
    const c = cellIndex(e.x, e.y);
    const a = this.cells[c];
    if (a.length === 0) this.touched.push(c);
    a.push(e);
  }
  cell(c: number): T[] { return this.cells[c]; }
  /** Ajoute dans `out` les entités des cellules couvrant le rectangle. */
  queryBox(x0: number, y0: number, x1: number, y1: number, out: T[]): void {
    const cx0 = Math.max(0, (x0 / CELL) | 0), cx1 = Math.min(COLS - 1, (x1 / CELL) | 0);
    const cy0 = Math.max(0, (y0 / CELL) | 0), cy1 = Math.min(COLS - 1, (y1 / CELL) | 0);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const a = this.cells[cy * COLS + cx];
        for (let i = 0; i < a.length; i++) out.push(a[i]);
      }
    }
  }
}

/** Grille PERSISTANTE des polygones : insertion / retrait / déplacement en O(1). */
export class ShapeGrid {
  private cells: Shape[][] = Array.from({ length: COLS * COLS }, () => []);
  cell(c: number): Shape[] { return this.cells[c]; }
  add(s: Shape): void {
    const c = cellIndex(s.x, s.y);
    const a = this.cells[c];
    s.cell = c; s.slot = a.length; a.push(s);
  }
  remove(s: Shape): void {
    const a = this.cells[s.cell];
    const last = a.pop()!;
    if (last !== s) { a[s.slot] = last; last.slot = s.slot; }
    s.cell = -1;
  }
  move(s: Shape, to: number): void {
    this.remove(s);
    const a = this.cells[to];
    s.cell = to; s.slot = a.length; a.push(s);
  }
  queryBox(x0: number, y0: number, x1: number, y1: number, out: Shape[]): void {
    const cx0 = Math.max(0, (x0 / CELL) | 0), cx1 = Math.min(COLS - 1, (x1 / CELL) | 0);
    const cy0 = Math.max(0, (y0 / CELL) | 0), cy1 = Math.min(COLS - 1, (y1 / CELL) | 0);
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const a = this.cells[cy * COLS + cx];
        for (let i = 0; i < a.length; i++) out.push(a[i]);
      }
    }
  }
}
export const WORLD_F = WORLD;
