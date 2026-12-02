/**
 * All gameplay tuning lives here so client and server agree on one source of truth.
 * Distances are world pixels, times are milliseconds.
 * Calibrated for the Saltern map scale (TILE = 20px): speeds/distances keep the
 * same tile-relative feel as the original 40px-tile prototype.
 */
/** Max distance at which the capture key lights up / capture succeeds, px.
 * Named so derived rules (spawn separation) reference one source of truth. */
const CAPTURE_DISTANCE = 30;

export const RULES = {
  /** Hider base movement speed, px/s (4.5 tiles/s). */
  hiderSpeed: 90,
  /** Seeker moves exactly 20% faster than the hider. */
  seekerSpeed: 90 * 1.2,
  /** Seconds to reach top speed from rest (physics acceleration). */
  accelTimeSec: 0.2,
  /** Exponential velocity decay per second when no input (friction). */
  frictionPerSec: 8,
  /** Max distance at which the capture key lights up / capture succeeds, px. */
  captureDistance: CAPTURE_DISTANCE,
  /** Trails keep only the most recent this-many ms of movement (fixed window). */
  trailDurationMs: 15000,
  /** Hider no-trail skill: length of the suppression window. */
  hiderSkillDurationMs: 5000,
  /** Hider no-trail skill cooldown measured from activation. */
  hiderSkillCooldownMs: 20000,
  /** Cooldown of the newer hider skills (blind/haste/slow/blink/bond), from activation. */
  hiderCombatCooldownMs: 45000,
  /** Effect length of the newer timed hider skills: haste window on the caster,
   * blind/slow debuff window on the seeker. */
  hiderCombatDurationMs: 3000,
  /** Blind/slow targeting range and blink distance, as a multiple of captureDistance. */
  hiderSkillRangeMult: 5,
  /** Bond (命运共同体) range as a multiple of captureDistance. */
  bondRangeMult: 7,
  /** Haste (加速): top-speed multiplier while active. */
  hasteSpeedMult: 2,
  /** Slowed seeker top speed as a fraction of the HIDER base speed. */
  slowedSeekerSpeedRatio: 0.9,
  /** Seeker attack skills (黑夜降临/君临天下): cooldown measured from activation. */
  seekerAttackCooldownMs: 45000,
  /** 黑夜降临: length of the darkness window on every hider. */
  nightfallDurationMs: 5000,
  /** 黑夜降临: seeker top-speed multiplier while active. */
  nightfallSpeedMult: 2,
  /** 黑夜降临: how much darker the hider-side fog COLOR gets (RGB channels
   * multiplied by 1 - this; the hider fog also switches from the seeker's
   * thin polygon to their own deep wall-occlusion polygon). */
  nightfallFogDarken: 0.2,
  /** 君临天下: length of the window in which every hider's speed is zero. */
  dominionDurationMs: 2000,
  /** Seeker eagle-eye skill: length of the no-fog + zoom-out window. */
  seekerSkillDurationMs: 3000,
  /** Seeker skill cooldown measured from activation. */
  seekerSkillCooldownMs: 45000,
  /** Seeker skill: camera zoom-out factor (map appears this-many-times smaller,
   * revealing a much larger area). Vision itself is wall-occlusion only, with
   * no distance cap. */
  seekerSkillZoomMult: 3,
  /** Expand/contract animation length for the seeker zoom change, ms. */
  visionRampMs: 400,
  /** Opacity of the seeker fog overlay when fully applied. */
  fogAlpha: 0.94,
  /** Hider thin-fog opacity outside the seeker's visibility polygon (map stays
   * readable); multiplied by the vision ramp so eagle-eye clears it too. */
  hiderThinFogAlpha: 0.4,
  /** Guaranteed minimum seeker↔hider spawn separation, px: 10× the capture
   * range. Hider↔hider distance is unconstrained. Spawns are drawn randomly
   * each round under this rule (shared/src/spawn.ts). */
  minSpawnDistancePx: CAPTURE_DISTANCE * 10,
  /** A dropped socket keeps its seat (role/position) this long for reconnect. */
  reconnectGraceMs: 30000,
  /** Round length; hiders win when it expires with any hider free. */
  roundDurationMs: 180000,
  /** Movement-locked countdown at round start; the HUD introduces each
   * player's assigned skill below the big number while it runs. */
  startCountdownMs: 5000,
  /** Player collision radius, px (fits 1-tile maintenance tunnels). */
  playerRadius: 7,
  maxHiders: 5,
  /** Client position report rate. */
  positionSendHz: 20,
  /** Server snapshot broadcast rate. */
  broadcastHz: 15,
} as const;

export type Role = 'seeker' | 'hider';

export function speedForRole(role: Role): number {
  return role === 'seeker' ? RULES.seekerSpeed : RULES.hiderSpeed;
}
