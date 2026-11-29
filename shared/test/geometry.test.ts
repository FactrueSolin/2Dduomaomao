import { describe, expect, it } from 'vitest';
import {
  canCapture,
  circleHitsWall,
  hasLineOfSight,
  moveWithCollision,
  raycastWall,
} from '../src/geometry';
import { COLS, ROWS, TILE, isWallTile } from '../src/map';
import { RULES } from '../src/rules';

const center = (c: number, r: number) => ({ x: (c + 0.5) * TILE, y: (r + 0.5) * TILE });
const floorAt = (c: number, r: number) => !isWallTile(c, r);

// Fixtures are scanned from the active grid so the tests stay map-agnostic.
function leftWallFixture() {
  for (let r = 1; r < ROWS - 1; r++)
    for (let c = 1; c < COLS - 1; c++)
      if (floorAt(c, r) && isWallTile(c - 1, r)) return { c, r };
  throw new Error('no left-wall fixture');
}
function leftWallTwoRowsFixture() {
  for (let r = 1; r < ROWS - 2; r++)
    for (let c = 1; c < COLS - 1; c++)
      if (floorAt(c, r) && isWallTile(c - 1, r) && isWallTile(c - 1, r + 1)) return { c, r };
  throw new Error('no two-row left-wall fixture');
}
function losBlockedFixture() {
  for (let r = 1; r < ROWS - 1; r++)
    for (let c = 2; c < COLS - 1; c++)
      if (floorAt(c, r) && isWallTile(c - 1, r) && floorAt(c - 2, r)) return { c, r };
  throw new Error('no LOS-blocked fixture');
}
function adjacentFloorFixture() {
  for (let r = 1; r < ROWS - 1; r++)
    for (let c = 1; c < COLS - 2; c++)
      if (floorAt(c, r) && floorAt(c + 1, r)) return { c, r };
  throw new Error('no adjacent-floor fixture');
}

describe('circle vs wall collision', () => {
  it('detects overlap with wall tiles', () => {
    const f = leftWallFixture();
    expect(circleHitsWall(center(f.c - 1, f.r).x, center(f.c - 1, f.r).y, RULES.playerRadius)).toBe(true);
    const p = center(f.c, f.r);
    expect(circleHitsWall(p.x, p.y, RULES.playerRadius)).toBe(false);
  });

  it('stops movement exactly at walls and slides along them', () => {
    const f = leftWallFixture();
    const start = center(f.c, f.r);
    const stopped = moveWithCollision(start.x, start.y, -10000, 0, RULES.playerRadius);
    expect(stopped.x).toBeCloseTo(f.c * TILE + RULES.playerRadius, 1);
    expect(stopped.y).toBe(start.y);
    const g = leftWallTwoRowsFixture();
    const s2 = center(g.c, g.r);
    const slid = moveWithCollision(s2.x, s2.y, -10000, 8, RULES.playerRadius);
    expect(slid.x).toBeCloseTo(g.c * TILE + RULES.playerRadius, 1);
    expect(slid.y).toBeCloseTo(s2.y + 8, 1);
  });

  it('does not tunnel through walls on large deltas', () => {
    const f = leftWallFixture();
    const start = center(f.c, f.r);
    const p = moveWithCollision(start.x, start.y, -5000, 0, RULES.playerRadius);
    expect(p.x).toBeGreaterThanOrEqual(f.c * TILE + RULES.playerRadius - 0.01);
  });
});

describe('line of sight', () => {
  it('is clear between adjacent floor tiles', () => {
    const f = adjacentFloorFixture();
    expect(hasLineOfSight(center(f.c, f.r), center(f.c + 1, f.r))).toBe(true);
  });

  it('is blocked by walls', () => {
    const f = losBlockedFixture();
    expect(hasLineOfSight(center(f.c, f.r), center(f.c - 2, f.r))).toBe(false);
  });

  it('raycast returns distance to wall', () => {
    const f = leftWallFixture();
    const p = center(f.c, f.r);
    const d = raycastWall(p.x, p.y, Math.PI, 1000);
    expect(d).toBeCloseTo(TILE / 2, 0);
  });
});

describe('capture predicate', () => {
  it('allows capture within distance with LOS', () => {
    const f = adjacentFloorFixture();
    const a = center(f.c, f.r);
    expect(canCapture(a, center(f.c + 1, f.r))).toBe(true);
    expect(canCapture(a, { x: a.x + RULES.captureDistance, y: a.y })).toBe(true);
  });
  it('rejects targets out of range', () => {
    const f = adjacentFloorFixture();
    expect(canCapture(center(f.c, f.r), center(f.c + 4, f.r))).toBe(false);
  });
  it('rejects targets behind walls even when close', () => {
    const f = leftWallFixture();
    const a = center(f.c, f.r);
    expect(canCapture(a, { x: f.c * TILE - 5, y: a.y })).toBe(false);
  });
});
