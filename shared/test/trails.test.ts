import { describe, expect, it } from 'vitest';
import { TrailBuffer } from '../src/trails';
import { RULES } from '../src/rules';

describe('TrailBuffer', () => {
  it('keeps only the fixed 15s time window of points', () => {
    const t = new TrailBuffer();
    t.push(0, 0, 0, false);
    t.push(10, 0, 5000, false);
    t.push(20, 0, 9000, false);
    t.push(30, 0, 16000, false);
    const points = t.getPoints(16000);
    expect(points.map((p) => p.t)).toEqual([5000, 9000, 16000]);
    expect(RULES.trailDurationMs).toBe(15000);
  });

  it('suppresses new points while the skill is active', () => {
    const t = new TrailBuffer();
    t.push(0, 0, 0, false);
    t.push(10, 0, 5000, true); // skill active: no point recorded
    t.push(20, 0, 9000, true);
    t.push(30, 0, 16000, false); // skill over: recording resumes
    const points = t.getPoints(16000);
    expect(points.map((p) => p.x)).toEqual([30]); // earlier points expired
  });

  it('does not pile up duplicate samples when standing still', () => {
    const t = new TrailBuffer();
    t.push(5, 5, 0, false);
    t.push(5, 5, 100, false);
    t.push(5, 5, 200, false);
    expect(t.getPoints(200)).toHaveLength(1);
  });

  it('breaks the polyline across a suppression gap (no bridge line)', () => {
    const t = new TrailBuffer();
    t.push(0, 0, 0, false);
    t.push(10, 0, 1000, false);
    t.push(500, 0, 2000, true); // skill active: suppressed, gap pending
    t.push(600, 0, 4000, false); // skill over: must start a NEW segment
    const pts = t.getPoints(4000);
    expect(pts.map((p) => p.x)).toEqual([0, 10, 600]);
    expect(pts[2].gap).toBe(true);
    expect(pts[1].gap).toBeUndefined();
  });

  it('does not mark a gap when suppression happens on an empty trail', () => {
    const t = new TrailBuffer();
    t.push(0, 0, 0, true);
    t.push(10, 0, 1000, false);
    expect(t.getPoints(1000)[0].gap).toBeUndefined();
  });

  it('breaks the polyline across a teleport jump (blink/bond)', () => {
    const t = new TrailBuffer();
    t.push(0, 0, 0, false);
    t.push(10, 0, 1000, false);
    t.push(300, 0, 1100, false); // 290px jump = teleport, not movement
    const pts = t.getPoints(1100);
    expect(pts[2].gap).toBe(true);
    expect(pts[1].gap).toBeUndefined();
  });
});

describe('speed rule', () => {
  it('makes the seeker exactly 20% faster', () => {
    expect(RULES.seekerSpeed).toBeCloseTo(RULES.hiderSpeed * 1.2, 6);
  });
});
