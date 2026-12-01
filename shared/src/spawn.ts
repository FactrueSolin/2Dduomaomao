import { COLS, ROWS, GRID, TILE, type Point } from './map';
import { RULES } from './rules';

/**
 * Random spawn draws. Every round the seeker AND every hider appear at fresh
 * random walkable tile centers — there are no fixed/prepared spawn points, so
 * positions are unlimited and unpredictable. One rule governs the draw: every
 * hider spawns strictly more than RULES.minSpawnDistancePx (10× the capture
 * range) from the seeker, so no hider starts within capture reach. Hider↔hider
 * distance is deliberately UNCONSTRAINED.
 *
 * The importer guarantees the active map's floor is a single connected
 * component (unreachable pockets are pruned), so every candidate tile is
 * reachable from every other.
 */

/** Walkable tile centers, cached (the grid is a compile-time constant). */
let floorCache: Point[] | null = null;
function floorTiles(): Point[] {
  if (!floorCache) {
    floorCache = [];
    for (let row = 0; row < ROWS; row++) {
      for (let col = 0; col < COLS; col++) {
        if (GRID[row * COLS + col] !== 0) {
          floorCache.push({ x: (col + 0.5) * TILE, y: (row + 0.5) * TILE });
        }
      }
    }
  }
  return floorCache;
}

/** Uniform random walkable tile center (lobby seating, debug renders). */
export function randomFloorPoint(rng: () => number = Math.random): Point {
  const tiles = floorTiles();
  return tiles[Math.floor(rng() * tiles.length)];
}

export interface SpawnDraw {
  seeker: Point;
  hiders: Point[];
}

/**
 * Draw one round's spawns: a uniform random seeker tile, then hider tiles
 * uniform among the candidates farther than minSpawnDistancePx from the
 * seeker. Shuffling once and taking the first valid candidate per hider is
 * sequential uniform sampling without replacement: a tile rejected for an
 * earlier hider is too close to the seeker for every later hider too, so one
 * forward pass suffices and always terminates. Throws only if the map cannot
 * fit the requested layout (the shipped Saltern map fits a full room with
 * room to spare — unit-tested over hundreds of draws).
 */
export function drawSpawns(
  hiderCount: number,
  rng: () => number = Math.random,
): SpawnDraw {
  const tiles = [...floorTiles()];
  for (let i = tiles.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
  }
  const min = RULES.minSpawnDistancePx;
  const seeker = tiles[0];
  const hiders: Point[] = [];
  let cursor = 1;
  for (let k = 0; k < hiderCount; k++) {
    while (cursor < tiles.length) {
      const p = tiles[cursor++];
      if (Math.hypot(p.x - seeker.x, p.y - seeker.y) > min) {
        hiders.push(p);
        break;
      }
    }
    if (hiders.length !== k + 1) {
      throw new Error(`map cannot fit ${hiderCount} hider spawns ${min}px from the seeker`);
    }
  }
  return { seeker, hiders };
}
