import { RULES } from './rules';

const smoothstep = (p: number) => p * p * (3 - 2 * p);

/**
 * Animated seeker eagle-eye. Two effects ramp together over visionRampMs, hold
 * for the skill duration, then ramp back:
 *   - zoom: camera scale 1 -> 1/seekerSkillZoomMult (map appears that-many-times
 *     smaller, revealing a much larger area at once);
 *   - fogFactor: normalized 1 -> 0 -> 1 multiplier applied to EVERY fog layer
 *     (the seeker's wall fog and the hider's thin fog), so during the skill all
 *     fog is fully cleared and the whole map is readable.
 * Pure and server-clock based so every client renders the same transition; the
 * gradual ramp keeps the player's sense of position intact (no instant jumps).
 * Outside the skill, vision has no distance cap — fog is wall occlusion only.
 */
export function seekerVisionAt(
  skillUntil: number,
  now: number,
): { zoom: number; fogFactor: number } {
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
