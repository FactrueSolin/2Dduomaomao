import { describe, expect, it } from 'vitest';
import {
  COMBAT_SKILLS,
  COMBAT_SKILL_KINDS,
  NOTRAIL_SKILL,
  RULES,
  SEEKER_ATTACK_SKILLS,
  SEEKER_ATTACK_SKILL_KINDS,
  SEEKER_SKILL,
  activeSeekerAttack,
  attackDefFor,
  bondTargetFor,
  dealCombatSkills,
  displayName,
  escapeSkillFor,
  randomCombatSkill,
  randomSeekerAttackSkill,
  speedMultFor,
  type PlayerState,
} from '../src/index';

function player(over: Partial<PlayerState> = {}): PlayerState {
  return {
    id: 'p',
    name: '小明',
    role: 'hider',
    x: 0,
    y: 0,
    dir: 0,
    captured: false,
    connected: true,
    skillUntil: 0,
    skillReadyAt: 0,
    attackSkill: null,
    attackUntil: 0,
    attackReadyAt: 0,
    blindUntil: 0,
    slowUntil: 0,
    ...over,
  };
}

describe('skill catalog', () => {
  it('draws combat skills from the five-skill pool only (no-trail is always-on)', () => {
    expect(COMBAT_SKILL_KINDS.sort()).toEqual(['blind', 'blink', 'bond', 'haste', 'slow']);
    for (let i = 0; i < 50; i++) expect(COMBAT_SKILL_KINDS).toContain(randomCombatSkill());
    expect(escapeSkillFor('hider').kind).toBe('notrail');
    expect(escapeSkillFor('seeker').kind).toBe('seeker');
  });

  it('deals unique combat skills per round, honoring available preferences', () => {
    for (let i = 0; i < 30; i++) {
      const dealt = dealCombatSkills([null, null, null, null, null]);
      expect(new Set(dealt).size).toBe(5);
    }
    const pref = dealCombatSkills(['blink', 'blink', null]);
    expect(pref[0]).toBe('blink');
    expect(pref[1]).not.toBe('blink'); // duplicate preference falls back to the deck
    expect(new Set(pref).size).toBe(3);
  });

  it('reserves room for future skills: pool >= maxHiders, deals a unique subset', () => {
    // The deal must not assume pool == room size: when the catalog grows,
    // each round simply leaves some skills out.
    expect(COMBAT_SKILL_KINDS.length).toBeGreaterThanOrEqual(RULES.maxHiders);
    for (let i = 0; i < 30; i++) {
      const dealt = dealCombatSkills([null, null]); // fewer hiders than skills
      expect(dealt).toHaveLength(2);
      expect(new Set(dealt).size).toBe(2);
      for (const k of dealt) expect(COMBAT_SKILL_KINDS).toContain(k);
    }
  });

  it('derives ranges from captureDistance (5x combat, 7x bond)', () => {
    expect(COMBAT_SKILLS.blind.rangePx).toBe(RULES.captureDistance * 5);
    expect(COMBAT_SKILLS.slow.rangePx).toBe(RULES.captureDistance * 5);
    expect(COMBAT_SKILLS.blink.rangePx).toBe(RULES.captureDistance * 5);
    expect(COMBAT_SKILLS.bond.rangePx).toBe(RULES.captureDistance * 7);
  });

  it('marks whiffable skills and the teammate-gated skill', () => {
    expect(COMBAT_SKILLS.blind.canMiss && COMBAT_SKILLS.blind.needsLos).toBe(true);
    expect(COMBAT_SKILLS.slow.canMiss && COMBAT_SKILLS.slow.needsLos).toBe(true);
    expect(COMBAT_SKILLS.bond.needsTeammate).toBe(true);
    expect(COMBAT_SKILLS.bond.canMiss).toBe(false);
    expect(COMBAT_SKILLS.blind.showRange && COMBAT_SKILLS.slow.showRange && COMBAT_SKILLS.bond.showRange).toBe(true);
  });

  it('uses 45s cooldowns for combat skills and keeps the legacy no-trail timing', () => {
    for (const kind of COMBAT_SKILL_KINDS) {
      expect(COMBAT_SKILLS[kind].cooldownMs).toBe(45000);
    }
    expect(NOTRAIL_SKILL.cooldownMs).toBe(RULES.hiderSkillCooldownMs);
    expect(SEEKER_SKILL.name).toBe('众神之父赐我视野');
  });
});

describe('seeker attack catalog', () => {
  it('draws from the seeker pool only, with the specified timing', () => {
    expect(SEEKER_ATTACK_SKILL_KINDS.sort()).toEqual(['dominion', 'nightfall']);
    for (let i = 0; i < 50; i++) {
      expect(SEEKER_ATTACK_SKILL_KINDS).toContain(randomSeekerAttackSkill());
    }
    expect(SEEKER_ATTACK_SKILLS.nightfall.durationMs).toBe(5000);
    expect(SEEKER_ATTACK_SKILLS.dominion.durationMs).toBe(2000);
    for (const kind of SEEKER_ATTACK_SKILL_KINDS) {
      expect(SEEKER_ATTACK_SKILLS[kind].cooldownMs).toBe(45000);
      expect(SEEKER_ATTACK_SKILLS[kind].canMiss).toBe(false);
      expect(SEEKER_ATTACK_SKILLS[kind].rangePx).toBeNull();
    }
  });

  it('attackDefFor picks the catalog by role and rejects foreign skills', () => {
    expect(attackDefFor('seeker', 'nightfall')?.name).toBe('黑夜降临');
    expect(attackDefFor('hider', 'blind')?.name).toBe('致盲');
    expect(attackDefFor('seeker', 'blind')).toBeNull();
    expect(attackDefFor('hider', 'nightfall')).toBeNull();
    expect(attackDefFor('seeker', null)).toBeNull();
  });
});

describe('displayName', () => {
  it('appends the drawn attack skill for BOTH roles', () => {
    expect(displayName(player({ attackSkill: 'blind' }))).toBe('小明·致盲');
    expect(displayName(player({ role: 'seeker', attackSkill: 'nightfall' }))).toBe('小明·黑夜降临');
    expect(displayName(player({ role: 'seeker', attackSkill: 'dominion' }))).toBe('小明·君临天下');
    expect(displayName(player())).toBe('小明');
    expect(displayName(player({ role: 'seeker', attackSkill: null }))).toBe('小明');
  });
});

describe('activeSeekerAttack', () => {
  it('reports the seeker attack skill only inside its effect window', () => {
    const seeker = player({ id: 's', role: 'seeker', attackSkill: 'nightfall', attackUntil: 1000 });
    expect(activeSeekerAttack([seeker], 999)).toBe('nightfall');
    expect(activeSeekerAttack([seeker], 1000)).toBeNull();
    expect(activeSeekerAttack([player()], 500)).toBeNull();
  });
});

describe('speedMultFor', () => {
  it('doubles hider speed during the haste window only', () => {
    const p = player({ attackSkill: 'haste', attackUntil: 1000 });
    expect(speedMultFor(p, 999, [p])).toBe(RULES.hasteSpeedMult);
    expect(speedMultFor(p, 1000, [p])).toBe(1);
    expect(speedMultFor(player({ attackSkill: 'blind', attackUntil: 1000 }), 500, [])).toBe(1);
  });

  it('drops the slowed seeker to 90% of the hider base speed', () => {
    const p = player({ role: 'seeker', slowUntil: 1000 });
    const mult = speedMultFor(p, 500, [p]);
    expect(RULES.seekerSpeed * mult).toBeCloseTo(RULES.hiderSpeed * 0.9, 6);
    expect(speedMultFor(p, 1000, [p])).toBe(1);
  });

  it('doubles the seeker during nightfall; slow composes multiplicatively', () => {
    const p = player({ role: 'seeker', attackSkill: 'nightfall', attackUntil: 1000 });
    expect(speedMultFor(p, 999, [p])).toBe(RULES.nightfallSpeedMult);
    expect(speedMultFor(p, 1000, [p])).toBe(1);
    const slowed = player({ role: 'seeker', attackSkill: 'nightfall', attackUntil: 1000, slowUntil: 1000 });
    const mult = speedMultFor(slowed, 500, [slowed]);
    expect(RULES.seekerSpeed * mult).toBeCloseTo(RULES.hiderSpeed * 0.9 * RULES.nightfallSpeedMult, 6);
  });

  it('君临天下 hard-freezes every hider (outranks haste) inside the window only', () => {
    const seeker = player({ id: 's', role: 'seeker', attackSkill: 'dominion', attackUntil: 1000 });
    const hider = player({ attackSkill: 'haste', attackUntil: 2000 });
    expect(speedMultFor(hider, 999, [seeker, hider])).toBe(0);
    expect(speedMultFor(hider, 1000, [seeker, hider])).toBe(RULES.hasteSpeedMult);
    expect(speedMultFor(player(), 500, [player()])).toBe(1);
  });
});

describe('bondTargetFor', () => {
  const me = player({ id: 'me', x: 0, y: 0 });
  it('picks the FARTHEST uncaptured teammate inside the range', () => {
    const near = player({ id: 'near', x: 20, y: 0 });
    const far = player({ id: 'far', x: 200, y: 0 });
    const out = player({ id: 'out', x: 400, y: 0 });
    const captured = player({ id: 'cap', x: 100, y: 0, captured: true });
    const seeker = player({ id: 'seek', role: 'seeker', x: 50, y: 0 });
    const target = bondTargetFor('me', me, [me, near, far, out, captured, seeker]);
    expect(target?.id).toBe('far');
  });

  it('returns null with no teammate in range (skill cannot fire)', () => {
    const out = player({ id: 'out', x: 400, y: 0 });
    expect(bondTargetFor('me', me, [me, out])).toBeNull();
  });
});
