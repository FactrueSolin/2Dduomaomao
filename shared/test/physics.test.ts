import { describe, expect, it } from 'vitest';
import { stepVelocity } from '../src/physics';
import { RULES } from '../src/rules';

describe('physics movement', () => {
  it('accelerates from rest to top speed in accelTimeSec', () => {
    const v = stepVelocity({ x: 0, y: 0 }, 1, 0, RULES.accelTimeSec, 'hider');
    expect(v.x).toBeCloseTo(RULES.hiderSpeed, 3);
    expect(v.y).toBe(0);
  });

  it('keeps the seeker 20% faster at top speed', () => {
    const h = stepVelocity({ x: 0, y: 0 }, 1, 0, 1, 'hider');
    const s = stepVelocity({ x: 0, y: 0 }, 1, 0, 1, 'seeker');
    expect(Math.hypot(s.x, s.y)).toBeCloseTo(Math.hypot(h.x, h.y) * 1.2, 3);
  });

  it('clamps speed on diagonals', () => {
    let v = { x: 0, y: 0 };
    for (let i = 0; i < 20; i++) v = stepVelocity(v, 1, 1, 0.05, 'hider');
    expect(Math.hypot(v.x, v.y)).toBeCloseTo(RULES.hiderSpeed, 3);
    expect(v.x).toBeCloseTo(v.y, 3);
  });

  it('decays with friction when input is released', () => {
    const v = stepVelocity({ x: RULES.hiderSpeed, y: 0 }, 0, 0, 0.5, 'hider');
    expect(Math.hypot(v.x, v.y)).toBeLessThan(5);
    const stopped = stepVelocity(v, 0, 0, 0.5, 'hider');
    expect(stopped).toEqual({ x: 0, y: 0 });
  });

  it('turns gradually instead of snapping direction', () => {
    const v = stepVelocity({ x: RULES.hiderSpeed, y: 0 }, 0, 1, 0.05, 'hider');
    expect(v.x).toBeGreaterThan(0); // old direction still carries
    expect(v.y).toBeGreaterThan(0);
  });

  it('scales top speed and acceleration by speedMult (haste / slow)', () => {
    const doubled = stepVelocity({ x: 0, y: 0 }, 1, 0, RULES.accelTimeSec, 'hider', 2);
    expect(doubled.x).toBeCloseTo(RULES.hiderSpeed * 2, 3);
    const slowedMult = (RULES.hiderSpeed * 0.9) / RULES.seekerSpeed;
    const slowed = stepVelocity({ x: 0, y: 0 }, 1, 0, 1, 'seeker', slowedMult);
    expect(Math.hypot(slowed.x, slowed.y)).toBeCloseTo(RULES.hiderSpeed * 0.9, 3);
    // Existing velocity above the new cap is clamped on the next input frame.
    const clamped = stepVelocity({ x: RULES.hiderSpeed * 2, y: 0 }, 1, 0, 0.05, 'hider', 1);
    expect(Math.hypot(clamped.x, clamped.y)).toBeLessThanOrEqual(RULES.hiderSpeed + 1e-6);
  });
});

