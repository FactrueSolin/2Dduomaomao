import { describe, expect, it } from 'vitest';
import {
  FUNCTION_KEYS,
  ROLE_ABILITIES,
  abilityFor,
  slotForCode,
} from '../src/input';

describe('function-key slots (I/O/P architectural reservation)', () => {
  it('binds I/O/P to the attack/escape/special semantic slots', () => {
    expect(FUNCTION_KEYS.attack).toMatchObject({ code: 'KeyI', label: 'I' });
    expect(FUNCTION_KEYS.escape).toMatchObject({ code: 'KeyO', label: 'O' });
    expect(FUNCTION_KEYS.special).toMatchObject({ code: 'KeyP', label: 'P' });
  });

  it('reverse-looks-up codes and ignores movement / legacy keys', () => {
    expect(slotForCode('KeyI')).toBe('attack');
    expect(slotForCode('KeyO')).toBe('escape');
    expect(slotForCode('KeyP')).toBe('special');
    for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'KeyQ', 'ArrowUp']) {
      expect(slotForCode(code)).toBeNull();
    }
  });

  it('seeker: I fires the drawn attack skill, O the vision skill, P captures', () => {
    expect(ROLE_ABILITIES.seeker).toEqual({ attack: 'attackSkill', escape: 'escapeSkill', special: 'capture' });
    expect(abilityFor('seeker', 'KeyI')).toBe('attackSkill');
    expect(abilityFor('seeker', 'KeyO')).toBe('escapeSkill');
    expect(abilityFor('seeker', 'KeyP')).toBe('capture');
  });

  it('hider: I fires the drawn combat skill, O the always-on no-trail, P reserved', () => {
    expect(ROLE_ABILITIES.hider).toEqual({ attack: 'attackSkill', escape: 'escapeSkill', special: null });
    expect(abilityFor('hider', 'KeyI')).toBe('attackSkill');
    expect(abilityFor('hider', 'KeyO')).toBe('escapeSkill');
    expect(abilityFor('hider', 'KeyP')).toBeNull();
  });

  it('legacy Q / Space no longer fire any ability', () => {
    for (const role of ['seeker', 'hider'] as const) {
      expect(abilityFor(role, 'KeyQ')).toBeNull();
      expect(abilityFor(role, 'Space')).toBeNull();
    }
  });
});
