import { describe, expect, it } from 'vitest';
import {
  blinkLanding,
  bondLanding,
  canCapture,
  circleHitsWall,
  hasLineOfSight,
  moveWithCollision,
  raycastWall,
} from '../src/geometry';
import { COLS, ROWS, TILE, WORLD_H, WORLD_W, isWallTile } from '../src/map';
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
function convexCornerFixture() {
  // A protruding wall vertex with open floor on both adjacent sides: the classic
  // corner a diagonally-moving player wedges on in narrow passages.
  for (let r = 1; r < ROWS - 2; r++)
    for (let c = 1; c < COLS - 2; c++)
      if (floorAt(c, r) && isWallTile(c + 1, r + 1) && floorAt(c + 1, r) && floorAt(c, r + 1))
        return { c, r };
  throw new Error('no convex-corner fixture');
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

  it('stops dead on a flat wall head-on (no corner assist)', () => {
    const f = leftWallFixture();
    const start = center(f.c, f.r);
    const res = moveWithCollision(start.x, start.y, -10000, 0, RULES.playerRadius);
    expect(res.cornerAssist).toBeNull();
    expect(res.normals.length).toBeGreaterThan(0);
  });

  it('squeezes around a convex corner instead of wedging on the vertex', () => {
    const f = convexCornerFixture();
    const start = center(f.c, f.r);
    // Aim straight at the protruding wall vertex (45° head-on): the old
    // axis-separated resolver blocked both axes and left the player stuck.
    const res = moveWithCollision(start.x, start.y, 14, 14, RULES.playerRadius);
    expect(res.cornerAssist).not.toBeNull();
    expect(circleHitsWall(res.x, res.y, RULES.playerRadius)).toBe(false);
    // The assist pushed the player off the head-on diagonal (sideways squeeze).
    const offDiagonal = Math.abs(res.x - start.x - (res.y - start.y));
    expect(offDiagonal).toBeGreaterThan(0.5);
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

describe('blink landing (闪现)', () => {
  const dist = RULES.captureDistance * RULES.hiderSkillRangeMult;

  it('lands exactly dist ahead on open floor', () => {
    // Scan a floor run long enough to hold the full blink distance.
    for (let r = 1; r < ROWS - 1; r++) {
      for (let c = 1; c < COLS - 10; c++) {
        let open = true;
        for (let k = 0; k <= 9; k++) if (isWallTile(c + k, r)) open = false;
        if (!open) continue;
        const p = center(c, r);
        const land = blinkLanding(p.x, p.y, 0, dist);
        expect(land.x).toBeCloseTo(p.x + dist, 1);
        expect(land.y).toBeCloseTo(p.y, 1);
        return;
      }
    }
    throw new Error('no open-floor run fixture');
  });

  it('passes THROUGH a wall when the nominal endpoint sits in it', () => {
    // Floor | wall(s) | floor: aim so the endpoint lands inside the wall band.
    for (let r = 1; r < ROWS - 1; r++) {
      for (let c = 2; c < COLS - 12; c++) {
        if (isWallTile(c, r) || !isWallTile(c + 1, r)) continue;
        let wallEnd = c + 1;
        while (wallEnd < COLS - 1 && isWallTile(wallEnd + 1, r)) wallEnd++;
        if (isWallTile(wallEnd + 1, r) || wallEnd + 2 >= COLS) continue;
        // Wall band 1..2 tiles thick, floor on both sides.
        if (wallEnd - c > 2) continue;
        const p = center(c, r);
        const d = (wallEnd - c + 0.5) * TILE; // endpoint inside the wall band
        if (d > dist) continue;
        const land = blinkLanding(p.x, p.y, 0, d);
        expect(land.x).toBeGreaterThan((wallEnd + 1) * TILE); // beyond the wall
        expect(circleHitsWall(land.x, land.y, RULES.playerRadius)).toBe(false);
        return;
      }
    }
    throw new Error('no thin-wall fixture');
  });

  it('never leaves the map: at the boundary it stops at the last free spot', () => {
    // Aim outward from every edge-adjacent floor tile; the landing must stay
    // inside the world rect and out of walls.
    const r = RULES.playerRadius;
    let checked = 0;
    for (let row = 0; row < ROWS; row++) {
      for (let col = 0; col < COLS; col++) {
        if (isWallTile(col, row)) continue;
        const edge =
          col <= 3 || col >= COLS - 4 || row <= 3 || row >= ROWS - 4;
        if (!edge) continue;
        const p = center(col, row);
        for (const dir of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
          const land = blinkLanding(p.x, p.y, dir, dist);
          expect(land.x).toBeGreaterThanOrEqual(r);
          expect(land.x).toBeLessThanOrEqual(WORLD_W - r);
          expect(land.y).toBeGreaterThanOrEqual(r);
          expect(land.y).toBeLessThanOrEqual(WORLD_H - r);
          expect(circleHitsWall(land.x, land.y, r)).toBe(false);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('bond landing (命运共同体)', () => {
  it('lands beside the teammate, offset toward the caster', () => {
    const f = adjacentFloorFixture();
    const target = center(f.c, f.r);
    const from = { x: target.x + 100, y: target.y };
    const land = bondLanding(target, from);
    const d = Math.hypot(land.x - target.x, land.y - target.y);
    expect(d).toBeGreaterThan(0);
    expect(d).toBeLessThanOrEqual(RULES.playerRadius * 2 + 3);
    expect(circleHitsWall(land.x, land.y, RULES.playerRadius)).toBe(false);
  });

  it('falls back to the teammate position when the offset spot is blocked', () => {
    const f = leftWallFixture();
    const target = center(f.c, f.r);
    // Caster stands inside the wall to the left: the toward-caster offset is blocked.
    const from = { x: target.x - 100, y: target.y };
    const land = bondLanding(target, from);
    expect(circleHitsWall(land.x, land.y, RULES.playerRadius)).toBe(false);
    expect(Math.hypot(land.x - target.x, land.y - target.y)).toBeLessThanOrEqual(
      RULES.playerRadius * 2 + 3,
    );
  });
});
