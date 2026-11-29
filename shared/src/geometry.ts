import { TILE, isWallTile } from './map';
import { RULES } from './rules';
import type { Point } from './map';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Circle (player) vs wall-tile overlap test. */
export function circleHitsWall(x: number, y: number, r: number): boolean {
  const minCol = Math.floor((x - r) / TILE);
  const maxCol = Math.floor((x + r) / TILE);
  const minRow = Math.floor((y - r) / TILE);
  const maxRow = Math.floor((y + r) / TILE);
  for (let row = minRow; row <= maxRow; row++) {
    for (let col = minCol; col <= maxCol; col++) {
      if (!isWallTile(col, row)) continue;
      const cx = clamp(x, col * TILE, (col + 1) * TILE);
      const cy = clamp(y, row * TILE, (row + 1) * TILE);
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy < r * r) return true;
    }
  }
  return false;
}

/**
 * Move with axis-separated collision so players slide along walls.
 * Large deltas are sub-stepped to avoid tunneling through thin walls.
 */
export function moveWithCollision(
  x: number,
  y: number,
  dx: number,
  dy: number,
  r: number,
): Point {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / (r * 0.5)));
  const sx = dx / steps;
  const sy = dy / steps;
  // When a sub-step is blocked, binary-search the largest free fraction so the
  // player rests exactly against the wall instead of one sub-step away.
  const settle = (from: number, delta: number, blocked: (v: number) => boolean): number => {
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 8; k++) {
      const mid = (lo + hi) / 2;
      if (blocked(from + delta * mid)) hi = mid;
      else lo = mid;
    }
    return from + delta * lo;
  };
  for (let i = 0; i < steps; i++) {
    const nx = x + sx;
    x = circleHitsWall(nx, y, r) ? settle(x, sx, (v) => circleHitsWall(v, y, r)) : nx;
    const ny = y + sy;
    y = circleHitsWall(x, ny, r) ? settle(y, sy, (v) => circleHitsWall(x, v, r)) : ny;
  }
  return { x, y };
}

/**
 * Grid DDA raycast. Returns the distance at which the ray hits a wall,
 * or maxDist when the path is clear. Assumes the origin tile is floor.
 */
export function raycastWall(x: number, y: number, angle: number, maxDist: number): number {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let col = Math.floor(x / TILE);
  let row = Math.floor(y / TILE);
  const stepX = dx > 0 ? 1 : -1;
  const stepY = dy > 0 ? 1 : -1;
  const tDeltaX = dx !== 0 ? Math.abs(TILE / dx) : Infinity;
  const tDeltaY = dy !== 0 ? Math.abs(TILE / dy) : Infinity;
  let tMaxX =
    dx !== 0 ? (dx > 0 ? (col + 1) * TILE - x : x - col * TILE) / Math.abs(dx) : Infinity;
  let tMaxY =
    dy !== 0 ? (dy > 0 ? (row + 1) * TILE - y : y - row * TILE) / Math.abs(dy) : Infinity;
  let t = 0;
  for (let i = 0; i < 512; i++) {
    if (tMaxX < tMaxY) {
      t = tMaxX;
      tMaxX += tDeltaX;
      col += stepX;
    } else {
      t = tMaxY;
      tMaxY += tDeltaY;
      row += stepY;
    }
    if (t >= maxDist) return maxDist;
    if (isWallTile(col, row)) return t;
  }
  return maxDist;
}

/** Line of sight: walls block vision (and therefore capture). */
export function hasLineOfSight(a: Point, b: Point): boolean {
  const dist = Math.hypot(b.x - a.x, b.y - a.y);
  if (dist === 0) return true;
  const angle = Math.atan2(b.y - a.y, b.x - a.x);
  return raycastWall(a.x, a.y, angle, dist) >= dist - 0.5;
}

/**
 * Capture predicate, computed by the seeker's client each frame:
 * close enough and not behind a wall. Vision has no distance cap, so proximity
 * (captureDistance) + line of sight are the only gates.
 */
export function canCapture(seeker: Point, target: Point): boolean {
  const dist = Math.hypot(target.x - seeker.x, target.y - seeker.y);
  return dist <= RULES.captureDistance && hasLineOfSight(seeker, target);
}
