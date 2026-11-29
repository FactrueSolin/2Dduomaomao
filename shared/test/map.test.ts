import { describe, expect, it } from 'vitest';
import { RULES } from '../src/rules';
import {
  COLS,
  GRID,
  ROWS,
  SPAWNS,
  TILE,
  buildRectGrid,
  isWallAt,
  isWallTile,
  RECT_COLS,
  RECT_ROWS,
} from '../src/map';

/** BFS over floor tiles; returns the reached index set. */
function bfs(
  grid: Uint8Array,
  cols: number,
  rows: number,
  start: number,
  isFloor: (v: number) => boolean = (v) => v !== 0,
): Set<number> {
  const seen = new Set<number>([start]);
  const queue = [start];
  while (queue.length) {
    const i = queue.pop()!;
    const x = i % cols;
    const y = Math.floor(i / cols);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || nx >= cols || ny < 0 || ny >= rows) continue;
      const ni = ny * cols + nx;
      if (isFloor(grid[ni]) && !seen.has(ni)) {
        seen.add(ni);
        queue.push(ni);
      }
    }
  }
  return seen;
}

const tileIndex = (p: { x: number; y: number }, cols: number) =>
  Math.floor(p.y / TILE) * cols + Math.floor(p.x / TILE);

describe('active map (Saltern import)', () => {
  it('has consistent grid dimensions', () => {
    expect(GRID.length).toBe(COLS * ROWS);
  });

  it('places every spawn on floor', () => {
    for (const p of [SPAWNS.seeker, ...SPAWNS.hiders]) {
      expect(isWallAt(p.x, p.y)).toBe(false);
    }
  });

  it('keeps every hider spawn at least minSpawnDistancePx from the seeker', () => {
    for (const h of SPAWNS.hiders) {
      const d = Math.hypot(h.x - SPAWNS.seeker.x, h.y - SPAWNS.seeker.y);
      expect(d).toBeGreaterThanOrEqual(RULES.minSpawnDistancePx);
    }
  });

  it('keeps the outer border solid (space void)', () => {
    for (let c = 0; c < COLS; c++) {
      expect(isWallTile(c, 0)).toBe(true);
      expect(isWallTile(c, ROWS - 1)).toBe(true);
    }
    for (let r = 0; r < ROWS; r++) {
      expect(isWallTile(0, r)).toBe(true);
      expect(isWallTile(COLS - 1, r)).toBe(true);
    }
  });

  it('connects all spawns and every floor tile in one component', () => {
    const reached = bfs(GRID, COLS, ROWS, tileIndex(SPAWNS.seeker, COLS));
    for (const h of SPAWNS.hiders) {
      expect(reached.has(tileIndex(h, COLS))).toBe(true);
    }
    let floorCount = 0;
    for (let i = 0; i < GRID.length; i++) if (GRID[i] !== 0) floorCount++;
    // After the importer prunes unreachable pockets, no floor may be sealed off.
    expect(reached.size).toBe(floorCount);
  });
});

describe('fallback rectangle map', () => {
  it('is fully connected from the hall spawn', () => {
    const grid = buildRectGrid();
    const start = 15 * RECT_COLS + 20;
    // Fallback grid encodes 0 = floor, 1 = wall (opposite of the active map).
    const reached = bfs(grid, RECT_COLS, RECT_ROWS, start, (v) => v === 0);
    let floorCount = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i] === 0) floorCount++;
    expect(reached.size).toBe(floorCount);
  });
});
