import { describe, expect, it } from 'vitest';
import { RULES } from '../src/rules';
import { isWallAt, type Point } from '../src/map';
import { circleHitsWall } from '../src/geometry';
import { drawSpawns, randomFloorPoint } from '../src/spawn';

/** Deterministic PRNG (mulberry32) so random draws are reproducible in tests. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

describe('random spawn draw', () => {
  it('places every spawn on walkable floor without wall overlap', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const { seeker, hiders } = drawSpawns(RULES.maxHiders, seeded(seed));
      for (const p of [seeker, ...hiders]) {
        expect(isWallAt(p.x, p.y)).toBe(false);
        expect(circleHitsWall(p.x, p.y, RULES.playerRadius)).toBe(false);
      }
    }
  });

  it('keeps every hider > minSpawnDistancePx from the seeker (full room, 300 draws)', () => {
    // The rule is seeker↔hider only: no hider starts within 10 capture ranges
    // of the seeker.
    for (let seed = 1; seed <= 300; seed++) {
      const { seeker, hiders } = drawSpawns(RULES.maxHiders, seeded(seed));
      expect(hiders).toHaveLength(RULES.maxHiders);
      for (const h of hiders) {
        expect(dist(seeker, h)).toBeGreaterThan(RULES.minSpawnDistancePx);
      }
    }
  });

  it('leaves hider↔hider distance unconstrained', () => {
    // With no pairwise rule, close hider pairs must occur across draws.
    let sawClosePair = false;
    for (let seed = 1; seed <= 300 && !sawClosePair; seed++) {
      const { hiders } = drawSpawns(RULES.maxHiders, seeded(seed));
      for (let i = 0; i < hiders.length && !sawClosePair; i++) {
        for (let j = i + 1; j < hiders.length; j++) {
          if (dist(hiders[i], hiders[j]) <= RULES.minSpawnDistancePx) sawClosePair = true;
        }
      }
    }
    expect(sawClosePair).toBe(true);
  });

  it('is deterministic for a seeded rng and unpredictable across seeds', () => {
    expect(drawSpawns(2, seeded(42))).toEqual(drawSpawns(2, seeded(42)));
    const seekers = new Set<string>();
    for (let seed = 1; seed <= 30; seed++) {
      const { seeker } = drawSpawns(0, seeded(seed));
      seekers.add(`${seeker.x},${seeker.y}`);
    }
    // Random, not a fixed point: 30 draws must scatter across the map.
    expect(seekers.size).toBeGreaterThan(10);
  });

  it('supports a seeker-only draw; randomFloorPoint stays walkable', () => {
    const { seeker, hiders } = drawSpawns(0, seeded(7));
    expect(hiders).toHaveLength(0);
    expect(isWallAt(seeker.x, seeker.y)).toBe(false);
    for (let seed = 1; seed <= 20; seed++) {
      const p = randomFloorPoint(seeded(seed));
      expect(isWallAt(p.x, p.y)).toBe(false);
    }
  });
});
