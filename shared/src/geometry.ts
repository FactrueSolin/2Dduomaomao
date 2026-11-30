import { TILE, WORLD_W, WORLD_H, isWallTile } from './map';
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

/** Result of a collision-resolved move. `x`/`y` are the final position. */
export interface MoveResult extends Point {
  /** Unit wall-contact normals (pointing away from the wall) resolved during the
   *  move; empty when unobstructed. Callers project velocity onto the tangent of
   *  each so players slide along walls instead of stopping dead. */
  normals: Point[];
  /** When a head-on convex-corner contact was nudged sideways, the unit tangent
   *  used. Callers redirect momentum along it so the player squeezes around the
   *  corner rather than wedging on the vertex. Null when no assist was applied. */
  cornerAssist: Point | null;
}

/** Resting gap left between circle and wall after depenetration, px. */
const CONTACT_EPS = 0.01;

interface Contact {
  nx: number;
  ny: number;
  depth: number;
  /** True when the closest wall point is a tile vertex (a convex corner). */
  corner: boolean;
}

/** Deepest circle-vs-wall-tile overlap near (x, y), or null when free. */
function deepestContact(x: number, y: number, r: number): Contact | null {
  let best: Contact | null = null;
  const minCol = Math.floor((x - r) / TILE);
  const maxCol = Math.floor((x + r) / TILE);
  const minRow = Math.floor((y - r) / TILE);
  const maxRow = Math.floor((y + r) / TILE);
  for (let row = minRow; row <= maxRow; row++) {
    for (let col = minCol; col <= maxCol; col++) {
      if (!isWallTile(col, row)) continue;
      const x0 = col * TILE;
      const x1 = (col + 1) * TILE;
      const y0 = row * TILE;
      const y1 = (row + 1) * TILE;
      const cx = clamp(x, x0, x1);
      const cy = clamp(y, y0, y1);
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      let nx: number;
      let ny: number;
      let depth: number;
      let corner: boolean;
      if (dist > 1e-9) {
        depth = r - dist;
        if (depth <= 0) continue;
        nx = dx / dist;
        ny = dy / dist;
        // Closest point is a vertex iff the center lies outside both tile spans.
        corner = (x < x0 || x > x1) && (y < y0 || y > y1);
      } else {
        // Center inside the tile: eject along the nearest face.
        const left = x - x0;
        const right = x1 - x;
        const top = y - y0;
        const bottom = y1 - y;
        const m = Math.min(left, right, top, bottom);
        corner = false;
        if (m === left) {
          nx = -1; ny = 0; depth = r + left;
        } else if (m === right) {
          nx = 1; ny = 0; depth = r + right;
        } else if (m === top) {
          nx = 0; ny = -1; depth = r + top;
        } else {
          nx = 0; ny = 1; depth = r + bottom;
        }
      }
      if (!best || depth > best.depth) best = { nx, ny, depth, corner };
    }
  }
  return best;
}

/**
 * Pick a free tangent to slide a head-on corner contact sideways. Prefers the
 * direction aligned with the intended motion; falls back to whichever side is
 * open. Returns null when both sides are blocked (a genuine dead end).
 */
function freeTangent(
  x: number,
  y: number,
  nx: number,
  ny: number,
  sx: number,
  sy: number,
  r: number,
): Point | null {
  const amt = Math.min(Math.hypot(sx, sy), r * 0.5);
  const cands: Point[] = [
    { x: -ny, y: nx },
    { x: ny, y: -nx },
  ];
  cands.sort((a, b) => b.x * sx + b.y * sy - (a.x * sx + a.y * sy));
  for (const t of cands) {
    if (!circleHitsWall(x + t.x * amt, y + t.y * amt, r)) return t;
  }
  return null;
}

/**
 * Move with contact-normal collision so players slide along walls and squeeze
 * around convex corners instead of wedging on them. Each sub-step depenetrates
 * the circle along the contact normal (radial at a corner, which arcs the player
 * around it) and preserves tangential motion. A head-on corner contact — where
 * depenetration cancels the whole step — gets a small sideways assist nudge.
 * Large deltas are sub-stepped to avoid tunneling through thin walls.
 */
export function moveWithCollision(
  x: number,
  y: number,
  dx: number,
  dy: number,
  r: number,
): MoveResult {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / (r * 0.5)));
  const sx = dx / steps;
  const sy = dy / steps;
  const stepLen = Math.hypot(sx, sy);
  const normals: Point[] = [];
  let assist: Point | null = null;
  const addNormal = (nx: number, ny: number): void => {
    for (const n of normals) if (n.x * nx + n.y * ny > 0.999) return;
    if (normals.length < 4) normals.push({ x: nx, y: ny });
  };
  for (let i = 0; i < steps; i++) {
    let px = x + sx;
    let py = y + sy;
    let corner: { nx: number; ny: number } | null = null;
    for (let iter = 0; iter < 3; iter++) {
      const c = deepestContact(px, py, r);
      if (!c) break;
      px += c.nx * (c.depth + CONTACT_EPS);
      py += c.ny * (c.depth + CONTACT_EPS);
      addNormal(c.nx, c.ny);
      if (c.corner) corner = { nx: c.nx, ny: c.ny };
    }
    // Head-on convex corner: depenetration cancelled the step. Squeeze the player
    // sideways around the vertex instead of leaving them wedged with zero speed.
    if (corner && stepLen > 0 && Math.hypot(px - x, py - y) < 0.25 * stepLen) {
      const t = freeTangent(px, py, corner.nx, corner.ny, sx, sy, r);
      if (t) {
        const amt = Math.min(stepLen, r * 0.5);
        px += t.x * amt;
        py += t.y * amt;
        assist = t;
      }
    }
    x = px;
    y = py;
  }
  return { x, y, normals, cornerAssist: assist };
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

/**
 * Blink (闪现) landing along the facing direction, with the wall-pass feel:
 *   - the nominal endpoint is dist px ahead (clamped to the world rect);
 *   - if it sits in a wall, keep going THROUGH the wall to the first free spot
 *     beyond it, so a max-range blink never wedges the player against a wall;
 *   - the map boundary is absolute: extension stops at the world edge and the
 *     landing backs off to the last free spot before it ("撞在墙上"), never
 *     clipping outside the map.
 * Pure + deterministic so the gold landing-dot preview and the server's
 * authoritative teleport always agree.
 */
export function blinkLanding(x: number, y: number, dir: number, dist: number): Point {
  const r = RULES.playerRadius;
  const ux = Math.cos(dir);
  const uy = Math.sin(dir);
  const inBounds = (px: number, py: number): boolean =>
    px >= r && px <= WORLD_W - r && py >= r && py <= WORLD_H - r;
  const clampX = (v: number): number => Math.max(r, Math.min(WORLD_W - r, v));
  const clampY = (v: number): number => Math.max(r, Math.min(WORLD_H - r, v));

  const ex = clampX(x + ux * dist);
  const ey = clampY(y + uy * dist);
  if (!circleHitsWall(ex, ey, r)) return { x: ex, y: ey };

  // Endpoint in a wall: extend through it until free, stopping at the map edge.
  const step = 2;
  const maxD = Math.hypot(WORLD_W, WORLD_H);
  for (let d = dist + step; d <= maxD; d += step) {
    const px = x + ux * d;
    const py = y + uy * d;
    if (!inBounds(px, py)) break;
    if (!circleHitsWall(px, py, r)) return { x: px, y: py };
  }
  // Map edge reached while still in wall: back off toward the origin to the
  // last free spot (the origin itself is always free, so this terminates).
  for (let d = dist; d >= 0; d -= step) {
    const px = clampX(x + ux * d);
    const py = clampY(y + uy * d);
    if (!circleHitsWall(px, py, r)) return { x: px, y: py };
  }
  return { x, y };
}

/**
 * Bond (命运共同体) landing: beside the target teammate, offset toward the
 * caster so the two circles do not fully overlap; falls back to the teammate's
 * own (always walkable) position when the offset spot is blocked.
 */
export function bondLanding(target: Point, from: Point): Point {
  const r = RULES.playerRadius;
  const d = Math.hypot(from.x - target.x, from.y - target.y);
  if (d > 1e-6) {
    const ox = target.x + ((from.x - target.x) / d) * (r * 2 + 2);
    const oy = target.y + ((from.y - target.y) / d) * (r * 2 + 2);
    if (!circleHitsWall(ox, oy, r)) return { x: ox, y: oy };
  }
  return { x: target.x, y: target.y };
}
