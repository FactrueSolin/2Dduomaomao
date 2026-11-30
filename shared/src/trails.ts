import { RULES } from './rules';

export interface TrailPoint {
  x: number;
  y: number;
  /** Local clock ms when the point was recorded. */
  t: number;
  /** True when a no-trail suppression gap precedes this point: the renderer
   * must NOT connect it to the previous point (no bridge across the skill). */
  gap?: boolean;
}

/** A position jump larger than this is a teleport (blink/bond): the trail must
 * start a new segment instead of drawing a bridge line across the map. */
export const TELEPORT_GAP_PX = 100;

/**
 * Fixed-length movement trail: keeps only the most recent
 * RULES.trailDurationMs of points. While the owner's no-trail skill is
 * active, new points are suppressed; existing points still expire naturally.
 * Each client maintains one buffer per player from the broadcast positions.
 */
export class TrailBuffer {
  private points: TrailPoint[] = [];
  /** Set when suppression interrupts an existing trail; consumed by the next
   * recorded point so the polyline breaks instead of bridging the gap. */
  private pendingGap = false;

  /** Record a position sample. `suppressed` = owner's skill is active. */
  push(x: number, y: number, now: number, suppressed: boolean): void {
    if (suppressed) {
      if (this.points.length > 0) this.pendingGap = true;
    } else {
      const last = this.points[this.points.length - 1];
      // Skip duplicate samples so standing still does not pile up points.
      if (!last || Math.hypot(x - last.x, y - last.y) > 1) {
        const jump = last ? Math.hypot(x - last.x, y - last.y) > TELEPORT_GAP_PX : false;
        this.points.push({ x, y, t: now, gap: this.pendingGap || jump || undefined });
        this.pendingGap = false;
      }
    }
    this.prune(now);
  }

  prune(now: number): void {
    const cutoff = now - RULES.trailDurationMs;
    let drop = 0;
    while (drop < this.points.length && this.points[drop].t < cutoff) drop++;
    if (drop > 0) this.points.splice(0, drop);
  }

  /** Points oldest-first, all within the trail window at `now`. */
  getPoints(now: number): TrailPoint[] {
    this.prune(now);
    return this.points;
  }

  clear(): void {
    this.points = [];
    this.pendingGap = false;
  }
}
