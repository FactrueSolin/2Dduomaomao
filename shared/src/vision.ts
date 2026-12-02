import { RULES } from './rules';
import { WORLD_W, WORLD_H } from './map';

const smoothstep = (p: number) => p * p * (3 - 2 * p);

/** Radius beyond which a vision cap is indistinguishable from unlimited. */
const MAP_DIAGONAL = Math.hypot(WORLD_W, WORLD_H);

export interface VisionState {
  zoom: number;
  fogFactor: number;
  /** null = unlimited wall-occlusion polygon; a number caps vision to a circle
   * of that radius (the blind debuff), still intersected with wall occlusion. */
  visionRadius: number | null;
}

/**
 * Animated seeker eagle-eye (众神之父赐我视野). Two effects ramp together over
 * visionRampMs, hold for the skill duration, then ramp back:
 *   - zoom: camera scale 1 -> 1/seekerSkillZoomMult (map appears that-many-times
 *     smaller, revealing a much larger area at once);
 *   - fogFactor: normalized 1 -> 0 -> 1 multiplier applied to EVERY fog layer
 *     (the seeker's wall fog and the hider's thin fog), so during the skill all
 *     fog is fully cleared and the whole map is readable.
 * Pure and server-clock based so every client renders the same transition; the
 * gradual ramp keeps the player's sense of position intact (no instant jumps).
 * Outside the skill, vision has no distance cap — fog is wall occlusion only.
 */
function eagleEyeAt(skillUntil: number, now: number): { zoom: number; fogFactor: number } {
  const zoomed = 1 / RULES.seekerSkillZoomMult;
  const ramp = RULES.visionRampMs;
  const idle = { zoom: 1, fogFactor: 1 };
  if (skillUntil <= 0) return idle;
  const start = skillUntil - RULES.seekerSkillDurationMs;
  if (now < start) return idle;
  if (now < start + ramp) {
    const p = smoothstep((now - start) / ramp);
    return { zoom: 1 + (zoomed - 1) * p, fogFactor: 1 - p };
  }
  if (now < skillUntil) return { zoom: zoomed, fogFactor: 0 };
  if (now < skillUntil + ramp) {
    const p = smoothstep((now - skillUntil) / ramp);
    return { zoom: zoomed + (1 - zoomed) * p, fogFactor: p };
  }
  return idle;
}

/**
 * Full seeker vision state. Priority rule: BLIND OUTRANKS EAGLE-EYE — while
 * the blind debuff is active the seeker sees only the capture-range circle,
 * even if 众神之父赐我视野 was cast before or during it. When the blind window
 * ends, the circle expands back over visionRampMs and blends into whatever
 * eagle-eye state is still running, so recovery never jumps.
 */
export function seekerVisionAt(
  skillUntil: number,
  blindUntil: number,
  now: number,
): VisionState {
  if (blindUntil > 0) {
    const start = blindUntil - RULES.hiderCombatDurationMs;
    if (now >= start && now < blindUntil) {
      return { zoom: 1, fogFactor: 1, visionRadius: RULES.captureDistance };
    }
    if (now >= blindUntil && now < blindUntil + RULES.visionRampMs) {
      const p = smoothstep((now - blindUntil) / RULES.visionRampMs);
      const eye = eagleEyeAt(skillUntil, now);
      const radius = RULES.captureDistance + (MAP_DIAGONAL - RULES.captureDistance) * p;
      return {
        zoom: 1 + (eye.zoom - 1) * p,
        fogFactor: 1 + (eye.fogFactor - 1) * p,
        visionRadius: radius >= MAP_DIAGONAL ? null : radius,
      };
    }
  }
  return { ...eagleEyeAt(skillUntil, now), visionRadius: null };
}

/**
 * Hider-side 黑夜降临 darkness factor: 0 = normal view, 1 = full nightfall
 * (own deep fog, only self + own trail visible). Ramps in over visionRampMs
 * at the window start, holds, then ramps back out after the window — the fog
 * never snaps over the player, preserving their sense of position (same
 * anti-jump rule as eagle-eye). Pure and server-clock based so every client
 * renders the same transition. The caller must check the seeker's drawn
 * attack skill is 'nightfall'; attackUntil alone carries the window.
 */
export function nightfallFactorAt(attackUntil: number, now: number): number {
  if (attackUntil <= 0) return 0;
  const start = attackUntil - RULES.nightfallDurationMs;
  const ramp = RULES.visionRampMs;
  if (now < start) return 0;
  if (now < start + ramp) return smoothstep((now - start) / ramp);
  if (now < attackUntil) return 1;
  if (now < attackUntil + ramp) return 1 - smoothstep((now - attackUntil) / ramp);
  return 0;
}
