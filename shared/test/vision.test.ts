import { describe, expect, it } from 'vitest';
import { seekerVisionAt } from '../src/vision';
import { RULES } from '../src/rules';

const zoomed = 1 / RULES.seekerSkillZoomMult;
const until = 100000;
const start = until - RULES.seekerSkillDurationMs;
const ramp = RULES.visionRampMs;

describe('seeker eagle-eye animation', () => {
  it('is 1:1 with full fog when no skill is active', () => {
    expect(seekerVisionAt(0, 5000)).toEqual({ zoom: 1, fogFactor: 1 });
    expect(seekerVisionAt(until, start - 1)).toEqual({ zoom: 1, fogFactor: 1 });
  });

  it('ramps zoom out while fog clears during expand', () => {
    const v = seekerVisionAt(until, start + ramp / 2);
    expect(v.zoom).toBeGreaterThan(zoomed);
    expect(v.zoom).toBeLessThan(1);
    expect(v.fogFactor).toBeGreaterThan(0);
    expect(v.fogFactor).toBeLessThan(1);
  });

  it('holds zoomed-out with ALL fog cleared during the skill', () => {
    expect(seekerVisionAt(until, start + ramp)).toEqual({ zoom: zoomed, fogFactor: 0 });
    expect(seekerVisionAt(until, until - 1)).toEqual({ zoom: zoomed, fogFactor: 0 });
  });

  it('ramps zoom back while fog returns during contract', () => {
    const v = seekerVisionAt(until, until + ramp / 2);
    expect(v.zoom).toBeGreaterThan(zoomed);
    expect(v.zoom).toBeLessThan(1);
    expect(v.fogFactor).toBeGreaterThan(0);
    expect(v.fogFactor).toBeLessThan(1);
  });

  it('is continuous at every phase boundary', () => {
    expect(seekerVisionAt(until, start)).toEqual({ zoom: 1, fogFactor: 1 });
    expect(seekerVisionAt(until, until)).toEqual({ zoom: zoomed, fogFactor: 0 });
    expect(seekerVisionAt(until, until + ramp)).toEqual({ zoom: 1, fogFactor: 1 });
    expect(seekerVisionAt(until, until + ramp + 1000)).toEqual({ zoom: 1, fogFactor: 1 });
  });

  it('zoom-out reveals seekerSkillZoomMult-times more world width', () => {
    expect(1 / seekerVisionAt(until, until - 1).zoom).toBe(RULES.seekerSkillZoomMult);
  });
});
