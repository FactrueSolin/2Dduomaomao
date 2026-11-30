import { RULES, type Role } from './rules';
import type { Point } from './map';
import type { PlayerState } from './protocol';

/**
 * Skill catalog: the single source of truth for every active skill's identity,
 * timing, targeting rules and player-facing summary. The server arbitrates
 * casts from these defs; the client renders buttons/ranges/help text from the
 * same defs, so tuning in RULES flows everywhere without hand-synced numbers.
 *
 * Key layout (see input.ts): every hider ALWAYS has 无痕 on the escape slot
 * (O); combat skills are offensive draws — each hider randomly gets ONE per
 * round on the attack slot (I), and their in-game display name becomes
 * 玩家名·技能名. The seeker's I is capture and O is 众神之父赐我视野.
 *
 * Extension: adding a future combat skill means adding one entry to
 * COMBAT_SKILLS (plus its CombatSkill union member). Buttons, range circles,
 * help text, the countdown card and the per-round deal all derive from the
 * catalog, and the deal draws a unique subset — a pool larger than maxHiders
 * simply leaves some skills out of any given round. The P key slot stays
 * reserved for future special abilities (see input.ts).
 */
export type CombatSkill = 'blind' | 'haste' | 'slow' | 'blink' | 'bond';
export type SkillKind = 'seeker' | 'notrail' | CombatSkill;

export interface SkillDef {
  kind: SkillKind;
  /** Display name (致盲 / 众神之父赐我视野 / …). */
  name: string;
  /** Effect length, ms: caster window for seeker/notrail/haste, debuff window
   * on the seeker for blind/slow, 0 for instant teleports. */
  durationMs: number;
  /** Cooldown measured from activation (misses still consume it). */
  cooldownMs: number;
  /** Targeting range / blink distance, px; null = no spatial range. */
  rangePx: number | null;
  /** Draw a range-indicator circle around the owner while the skill is ready. */
  showRange: boolean;
  /** Targeting requires line of sight (cannot fire through walls). */
  needsLos: boolean;
  /** Can miss (target out of range / behind a wall); the cast still fires. */
  canMiss: boolean;
  /** Requires a teammate inside the range; cannot fire at all otherwise. */
  needsTeammate: boolean;
  /** One-line player-facing summary (countdown card + help page). */
  summary: string;
}

const sec = (ms: number): string => `${ms / 1000}s`;
const combatRange = RULES.captureDistance * RULES.hiderSkillRangeMult;
const bondRange = RULES.captureDistance * RULES.bondRangeMult;

export const SEEKER_SKILL: SkillDef = {
  kind: 'seeker',
  name: '众神之父赐我视野',
  durationMs: RULES.seekerSkillDurationMs,
  cooldownMs: RULES.seekerSkillCooldownMs,
  rangePx: null,
  showRange: false,
  needsLos: false,
  canMiss: false,
  needsTeammate: false,
  summary: `${sec(RULES.seekerSkillDurationMs)} 内清除所有迷雾、镜头拉远 ×${RULES.seekerSkillZoomMult}，一次看清大块地图（含墙后）`,
};

export const NOTRAIL_SKILL: SkillDef = {
  kind: 'notrail',
  name: '无痕',
  durationMs: RULES.hiderSkillDurationMs,
  cooldownMs: RULES.hiderSkillCooldownMs,
  rangePx: null,
  showRange: false,
  needsLos: false,
  canMiss: false,
  needsTeammate: false,
  summary: `${sec(RULES.hiderSkillDurationMs)} 内不留新痕迹，旧痕迹自然淡出；技能前后的痕迹段断开`,
};

/** Offensive skills randomly drawn onto the hider's attack slot (I). The pool
 * may grow beyond maxHiders; each round deals a unique subset (see below). */
export const COMBAT_SKILLS: Record<CombatSkill, SkillDef> = {
  blind: {
    kind: 'blind',
    name: '致盲',
    durationMs: RULES.hiderCombatDurationMs,
    cooldownMs: RULES.hiderCombatCooldownMs,
    rangePx: combatRange,
    showRange: true,
    needsLos: true,
    canMiss: true,
    needsTeammate: false,
    summary: `命中后追击者视野缩小到捕捉范围（视野圆），持续 ${sec(RULES.hiderCombatDurationMs)}；超出范围或隔墙会未命中`,
  },
  haste: {
    kind: 'haste',
    name: '加速',
    durationMs: RULES.hiderCombatDurationMs,
    cooldownMs: RULES.hiderCombatCooldownMs,
    rangePx: null,
    showRange: false,
    needsLos: false,
    canMiss: false,
    needsTeammate: false,
    summary: `${sec(RULES.hiderCombatDurationMs)} 内移动速度 +${Math.round((RULES.hasteSpeedMult - 1) * 100)}%`,
  },
  slow: {
    kind: 'slow',
    name: '减速',
    durationMs: RULES.hiderCombatDurationMs,
    cooldownMs: RULES.hiderCombatCooldownMs,
    rangePx: combatRange,
    showRange: true,
    needsLos: true,
    canMiss: true,
    needsTeammate: false,
    summary: `命中后追击者移速大幅降低，持续 ${sec(RULES.hiderCombatDurationMs)}；超出范围或隔墙会未命中`,
  },
  blink: {
    kind: 'blink',
    name: '闪现',
    durationMs: 0,
    cooldownMs: RULES.hiderCombatCooldownMs,
    rangePx: combatRange,
    showRange: false,
    needsLos: false,
    canMiss: false,
    needsTeammate: false,
    summary: `沿前进方向瞬移 ${combatRange}px，可穿墙`,
  },
  bond: {
    kind: 'bond',
    name: '命运共同体',
    durationMs: 0,
    cooldownMs: RULES.hiderCombatCooldownMs,
    rangePx: bondRange,
    showRange: true,
    needsLos: false,
    canMiss: false,
    needsTeammate: true,
    summary: `瞬移到 ${bondRange}px 内最远的队友身边；范围内没有队友时无法发动`,
  },
};

export const COMBAT_SKILL_KINDS = Object.keys(COMBAT_SKILLS) as CombatSkill[];

/** One random combat skill per hider per round (uniform over the pool). */
export function randomCombatSkill(): CombatSkill {
  return COMBAT_SKILL_KINDS[Math.floor(Math.random() * COMBAT_SKILL_KINDS.length)];
}

/**
 * Deal combat skills for one round: unique per hider (no duplicates within a
 * round). Preferences (debug choreography) are honored when still available;
 * everyone else draws from a shuffled deck. The pool is NOT assumed to equal
 * the room size: with more skills than hiders, each round deals a unique
 * subset and the rest sit out — that is the reserved room for future skills.
 * Invariant (unit-tested): pool size >= RULES.maxHiders, so a full room can
 * always be dealt without duplicates.
 */
export function dealCombatSkills(preferred: readonly (CombatSkill | null)[]): CombatSkill[] {
  const deck = [...COMBAT_SKILL_KINDS];
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return preferred.map((pref) => {
    const idx = pref ? deck.indexOf(pref) : -1;
    if (idx >= 0) return deck.splice(idx, 1)[0];
    return deck.shift() ?? randomCombatSkill();
  });
}

/** The def fired from the escape slot (O): fixed per role. */
export function escapeSkillFor(role: Role): SkillDef {
  return role === 'seeker' ? SEEKER_SKILL : NOTRAIL_SKILL;
}

/** The def fired from the attack slot (I) by a hider, or null between rounds. */
export function combatDefFor(skill: CombatSkill | null): SkillDef | null {
  return skill ? COMBAT_SKILLS[skill] : null;
}

/** In-game name: hiders show 玩家名·技能名 once a combat skill is drawn. */
export function displayName(p: {
  name: string;
  role: Role;
  attackSkill: CombatSkill | null;
}): string {
  return p.role === 'hider' && p.attackSkill
    ? `${p.name}·${COMBAT_SKILLS[p.attackSkill].name}`
    : p.name;
}

/** Top-speed multiplier from active effects: haste doubles the hider's speed;
 * a slowed seeker drops to slowedSeekerSpeedRatio × the hider base speed. */
export function speedMultFor(p: PlayerState, serverNow: number): number {
  if (p.role === 'hider') {
    return p.attackSkill === 'haste' && p.attackUntil > serverNow ? RULES.hasteSpeedMult : 1;
  }
  return p.slowUntil > serverNow
    ? (RULES.hiderSpeed * RULES.slowedSeekerSpeedRatio) / RULES.seekerSpeed
    : 1;
}

/** Bond targeting rule (shared by server arbitration and client button light):
 * the FARTHEST uncaptured teammate hider within range, or null when none. */
export function bondTargetFor(
  casterId: string,
  from: Point,
  players: readonly PlayerState[],
): PlayerState | null {
  const range = COMBAT_SKILLS.bond.rangePx ?? 0;
  let best: PlayerState | null = null;
  let bestDist = -1;
  for (const p of players) {
    if (p.id === casterId || p.role !== 'hider' || p.captured) continue;
    const d = Math.hypot(p.x - from.x, p.y - from.y);
    if (d <= range && d > bestDist) {
      bestDist = d;
      best = p;
    }
  }
  return best;
}
