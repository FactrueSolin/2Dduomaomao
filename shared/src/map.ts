import { SALTERN } from './maps/saltern';

/**
 * Active map: SS14 Saltern station layout (MIT), imported by
 * scripts/import-ss14-map.mjs into maps/saltern.ts. Tile classes:
 * 0 = wall/void, 1 = floor, 2 = maintenance tunnel floor.
 * The original hand-authored rectangle map is kept below as a fallback
 * (buildRectGrid) for tests and reference.
 */
export const TILE = SALTERN.tile;
export const COLS = SALTERN.cols;
export const ROWS = SALTERN.rows;
export const WORLD_W = COLS * TILE; // 3200
export const WORLD_H = ROWS * TILE; // 1920
export const MAP_SOURCE = 'saltern (space-station-14, MIT)';

/** atob exists in browsers and Node >= 16, so this stays universal. */
function decodeGrid(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export const GRID: Uint8Array = decodeGrid(SALTERN.grid);

export function isWallTile(col: number, row: number): boolean {
  if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return true;
  return GRID[row * COLS + col] === 0;
}

/** Maintenance tunnels: walkable, rendered distinctly (orange). */
export function isMaintTile(col: number, row: number): boolean {
  if (col < 0 || col >= COLS || row < 0 || row >= ROWS) return false;
  return GRID[row * COLS + col] === 2;
}

export function isWallAt(x: number, y: number): boolean {
  return isWallTile(Math.floor(x / TILE), Math.floor(y / TILE));
}

export interface Point {
  x: number;
  y: number;
}

const tileCenter = (t: readonly [number, number]): Point => ({
  x: (t[0] + 0.5) * TILE,
  y: (t[1] + 0.5) * TILE,
});

/** Chosen by the importer: seeker near the hub, hiders spread across decks. */
export const SPAWNS: { seeker: Point; hiders: Point[] } = {
  seeker: tileCenter(SALTERN.spawns.seeker),
  hiders: SALTERN.spawns.hiders.map(tileCenter),
};

/** Imported map carries no room names; renderer skips labels when empty. */
export const ROOM_LABELS: { name: string; x: number; y: number }[] = [];

// --- fallback: original rectangle-authored map -------------------------------

export interface MapRect {
  name?: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Rooms carry display names; coordinates are in tiles. */
export const ROOMS: MapRect[] = [
  { name: '中央大厅', x: 15, y: 11, w: 10, h: 8 },
  { name: '储藏室', x: 17, y: 2, w: 6, h: 5 },
  { name: '左上房间', x: 2, y: 2, w: 9, h: 6 },
  { name: '右上房间', x: 29, y: 2, w: 9, h: 6 },
  { name: '左侧房间', x: 2, y: 12, w: 8, h: 7 },
  { name: '右侧房间', x: 30, y: 12, w: 8, h: 7 },
  { name: '左下房间', x: 2, y: 23, w: 9, h: 5 },
  { name: '右下房间', x: 29, y: 23, w: 9, h: 5 },
  { name: '电机房', x: 17, y: 24, w: 6, h: 4 },
];

/** Corridors are 2 tiles wide and touch the rooms they connect. */
export const CORRIDORS: MapRect[] = [
  { x: 11, y: 4, w: 6, h: 2 },
  { x: 23, y: 4, w: 6, h: 2 },
  { x: 5, y: 8, w: 2, h: 4 },
  { x: 33, y: 8, w: 2, h: 4 },
  { x: 19, y: 7, w: 2, h: 4 },
  { x: 10, y: 14, w: 5, h: 2 },
  { x: 25, y: 14, w: 5, h: 2 },
  { x: 19, y: 19, w: 2, h: 5 },
  { x: 5, y: 19, w: 2, h: 4 },
  { x: 33, y: 19, w: 2, h: 4 },
  { x: 11, y: 25, w: 6, h: 2 },
  { x: 23, y: 25, w: 6, h: 2 },
];

export const RECT_COLS = 40;
export const RECT_ROWS = 30;

/** Builds the fallback grid (1 = wall, 0 = floor) from the rectangles. */
export function buildRectGrid(): Uint8Array {
  const grid = new Uint8Array(RECT_COLS * RECT_ROWS).fill(1);
  for (const r of [...ROOMS, ...CORRIDORS]) {
    for (let row = r.y; row < r.y + r.h; row++) {
      for (let col = r.x; col < r.x + r.w; col++) {
        if (col >= 0 && col < RECT_COLS && row >= 0 && row < RECT_ROWS) {
          grid[row * RECT_COLS + col] = 0;
        }
      }
    }
  }
  return grid;
}
