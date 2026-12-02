import { describe, expect, it } from 'vitest';
import { nightfallFactorAt, seekerVisionAt } from '../src/vision';
import { RULES } from '../src/rules';

const zoomed = 1 / RULES.seekerSkillZoomMult;
const until = 100000;
const start = until - RULES.seekerSkillDurationMs;
const ramp = RULES.visionRampMs;
const idle = { zoom: 1, fogFactor: 1, visionRadius: null };

describe('seeker eagle-eye animation', () => {
  it('is 1:1 with full fog when no skill is active', () => {
    expect(seekerVisionAt(0, 0, 5000)).toEqual(idle);
    expect(seekerVisionAt(until, 0, start - 1)).toEqual(idle);
  });

  it('ramps zoom out while fog clears during expand', () => {
    const v = seekerVisionAt(until, 0, start + ramp / 2);
    expect(v.zoom).toBeGreaterThan(zoomed);
    expect(v.zoom).toBeLessThan(1);
    expect(v.fogFactor).toBeGreaterThan(0);
    expect(v.fogFactor).toBeLessThan(1);
  });

  it('holds zoomed-out with ALL fog cleared during the skill', () => {
    expect(seekerVisionAt(until, 0, start + ramp)).toEqual({ zoom: zoomed, fogFactor: 0, visionRadius: null });
    expect(seekerVisionAt(until, 0, until - 1)).toEqual({ zoom: zoomed, fogFactor: 0, visionRadius: null });
  });

  it('ramps zoom back while fog returns during contract', () => {
    const v = seekerVisionAt(until, 0, until + ramp / 2);
    expect(v.zoom).toBeGreaterThan(zoomed);
    expect(v.zoom).toBeLessThan(1);
    expect(v.fogFactor).toBeGreaterThan(0);
    expect(v.fogFactor).toBeLessThan(1);
  });

  it('is continuous at every phase boundary', () => {
    expect(seekerVisionAt(until, 0, start)).toEqual(idle);
    expect(seekerVisionAt(until, 0, until)).toEqual({ zoom: zoomed, fogFactor: 0, visionRadius: null });
    expect(seekerVisionAt(until, 0, until + ramp)).toEqual(idle);
    expect(seekerVisionAt(until, 0, until + ramp + 1000)).toEqual(idle);
  });

  it('zoom-out reveals seekerSkillZoomMult-times more world width', () => {
    expect(1 / seekerVisionAt(until, 0, until - 1).zoom).toBe(RULES.seekerSkillZoomMult);
  });
});

describe('blind debuff (致盲)', () => {
  const blindUntil = 200000;
  const blindStart = blindUntil - RULES.hiderCombatDurationMs;
  const circle = { zoom: 1, fogFactor: 1, visionRadius: RULES.captureDistance };

  it('shrinks vision to the capture circle while active', () => {
    expect(seekerVisionAt(0, blindUntil, blindStart)).toEqual(circle);
    expect(seekerVisionAt(0, blindUntil, blindUntil - 1)).toEqual(circle);
  });

  it('OUTRANKS eagle-eye cast before or during the blind window', () => {
    // Eagle-eye fully zoomed-out when blind lands (cast 2s earlier).
    const eyeBefore = blindStart + 1000;
    expect(seekerVisionAt(eyeBefore, blindUntil, blindStart + 1000)).toEqual(circle);
    // Eagle-eye cast mid-blind: still only the capture circle.
    const eyeMid = blindStart + 500 + RULES.seekerSkillDurationMs;
    expect(seekerVisionAt(eyeMid, blindUntil, blindStart + 1500)).toEqual(circle);
  });

  it('expands the circle back smoothly after the window, blending into eagle-eye', () => {
    const eyeUntil = blindUntil + RULES.seekerSkillDurationMs; // eagle still holding
    const mid = seekerVisionAt(eyeUntil, blindUntil, blindUntil + ramp / 2);
    expect(mid.visionRadius).not.toBeNull();
    expect(mid.visionRadius!).toBeGreaterThan(RULES.captureDistance);
    expect(mid.zoom).toBeLessThan(1); // blending toward the zoomed-out eagle state
    expect(mid.fogFactor).toBeLessThan(1);
    // Fully recovered: unlimited wall-occlusion vision again.
    expect(seekerVisionAt(0, blindUntil, blindUntil + ramp)).toEqual(idle);
  });

  it('ignores an expired blind window', () => {
    expect(seekerVisionAt(0, blindUntil, blindUntil + ramp + 1000)).toEqual(idle);
  });
});

describe('nightfall hider darkness ramp (黑夜降临)', () => {
  const nfUntil = 300000;
  const nfStart = nfUntil - RULES.nightfallDurationMs;

  it('is 0 outside the window and its ramps', () => {
    expect(nightfallFactorAt(0, 5000)).toBe(0);
    expect(nightfallFactorAt(nfUntil, nfStart - 1)).toBe(0);
    expect(nightfallFactorAt(nfUntil, nfUntil + ramp + 1000)).toBe(0);
  });

  it('ramps in smoothly, holds at 1, then ramps back out (no snap)', () => {
    const mid = nightfallFactorAt(nfUntil, nfStart + ramp / 2);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
    expect(nightfallFactorAt(nfUntil, nfStart + ramp)).toBe(1);
    expect(nightfallFactorAt(nfUntil, nfUntil - 1)).toBe(1);
    const out = nightfallFactorAt(nfUntil, nfUntil + ramp / 2);
    expect(out).toBeGreaterThan(0);
    expect(out).toBeLessThan(1);
  });

  it('is continuous at every phase boundary', () => {
    expect(nightfallFactorAt(nfUntil, nfStart)).toBe(0);
    expect(nightfallFactorAt(nfUntil, nfUntil)).toBe(1);
    expect(nightfallFactorAt(nfUntil, nfUntil + ramp)).toBe(0);
  });
});
