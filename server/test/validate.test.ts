import { describe, expect, it } from 'vitest';
import { validateClientMessage } from '../src/validate';

describe('validateClientMessage', () => {
  it('accepts well-formed messages of every type', () => {
    expect(validateClientMessage({ type: 'join', name: 'A' })).toEqual({ type: 'join', name: 'A' });
    expect(
      validateClientMessage({
        type: 'join',
        name: 'A',
        preferRole: 'seeker',
        resumeId: 'p1',
        resumeToken: 't1',
        preferCombat: 'blind',
        preferSpawn: { x: 100, y: 200 },
      }),
    ).toEqual({
      type: 'join',
      name: 'A',
      preferRole: 'seeker',
      resumeId: 'p1',
      resumeToken: 't1',
      preferCombat: 'blind',
      preferSpawn: { x: 100, y: 200 },
    });
    expect(validateClientMessage({ type: 'move', x: 1.5, y: -2, dir: 0 })).toEqual({
      type: 'move',
      x: 1.5,
      y: -2,
      dir: 0,
    });
    expect(validateClientMessage({ type: 'skill', slot: 'attack' })).toEqual({
      type: 'skill',
      slot: 'attack',
    });
    expect(validateClientMessage({ type: 'skill', slot: 'escape' })).toEqual({
      type: 'skill',
      slot: 'escape',
    });
    expect(validateClientMessage({ type: 'capture', targetId: 'p2' })).toEqual({
      type: 'capture',
      targetId: 'p2',
    });
    expect(validateClientMessage({ type: 'kick', targetId: 'p2' })).toEqual({
      type: 'kick',
      targetId: 'p2',
    });
    expect(validateClientMessage({ type: 'debug_end', result: 'seeker_win' })).toEqual({
      type: 'debug_end',
      result: 'seeker_win',
    });
    expect(validateClientMessage({ type: 'debug_end', result: 'hiders_win' })).toEqual({
      type: 'debug_end',
      result: 'hiders_win',
    });
    expect(validateClientMessage({ type: 'debug_skill', skill: 'blink' })).toEqual({
      type: 'debug_skill',
      skill: 'blink',
    });
    expect(validateClientMessage({ type: 'start' })).toEqual({ type: 'start' });
    expect(validateClientMessage({ type: 'toLobby' })).toEqual({ type: 'toLobby' });
    expect(validateClientMessage({ type: 'leave' })).toEqual({ type: 'leave' });
  });

  it('strips unknown extra fields', () => {
    expect(validateClientMessage({ type: 'start', evil: 1 })).toEqual({ type: 'start' });
    expect(
      validateClientMessage({ type: 'join', name: 'A', resumeToken: 't', extra: true }),
    ).toEqual({ type: 'join', name: 'A', resumeToken: 't' });
  });

  it('rejects non-objects and unknown types', () => {
    for (const bad of [null, undefined, 1, 'join', true, [], [1, 2], {}]) {
      expect(validateClientMessage(bad)).toBeNull();
    }
    expect(validateClientMessage({ type: 'bogus' })).toBeNull();
    // 'disconnect' is gateway-internal, never a valid client message.
    expect(validateClientMessage({ type: 'disconnect' })).toBeNull();
    expect(validateClientMessage({ name: 'A' })).toBeNull();
  });

  it('rejects malformed join', () => {
    expect(validateClientMessage({ type: 'join', name: 123 })).toBeNull();
    expect(validateClientMessage({ type: 'join' })).toBeNull();
    expect(validateClientMessage({ type: 'join', name: 'A', preferRole: 'admin' })).toBeNull();
    expect(validateClientMessage({ type: 'join', name: 'A', preferRole: 1 })).toBeNull();
    expect(validateClientMessage({ type: 'join', name: 'A', resumeId: 5 })).toBeNull();
    expect(validateClientMessage({ type: 'join', name: 'A', resumeToken: {} })).toBeNull();
    expect(validateClientMessage({ type: 'join', name: 'A', preferCombat: 'nope' })).toBeNull();
    // Seeker attack skills are valid preferCombat values too.
    expect(validateClientMessage({ type: 'join', name: 'A', preferCombat: 'nightfall' })).toEqual({
      type: 'join',
      name: 'A',
      preferCombat: 'nightfall',
    });
    expect(validateClientMessage({ type: 'join', name: 'A', preferCombat: 'dominion' })).toEqual({
      type: 'join',
      name: 'A',
      preferCombat: 'dominion',
    });
    // Prototype-chain keys are not own catalog entries.
    expect(validateClientMessage({ type: 'join', name: 'A', preferCombat: 'toString' })).toBeNull();
    expect(validateClientMessage({ type: 'join', name: 'A', preferCombat: '__proto__' })).toBeNull();
    expect(validateClientMessage({ type: 'join', name: 'A', preferSpawn: '100,200' })).toBeNull();
    expect(validateClientMessage({ type: 'join', name: 'A', preferSpawn: { x: 100 } })).toBeNull();
    expect(
      validateClientMessage({ type: 'join', name: 'A', preferSpawn: { x: NaN, y: 200 } }),
    ).toBeNull();
  });

  it('rejects non-finite move coordinates', () => {
    expect(validateClientMessage({ type: 'move', x: '1', y: 0, dir: 0 })).toBeNull();
    expect(validateClientMessage({ type: 'move', x: NaN, y: 0, dir: 0 })).toBeNull();
    expect(validateClientMessage({ type: 'move', x: Infinity, y: 0, dir: 0 })).toBeNull();
    expect(validateClientMessage({ type: 'move', x: 0, y: null, dir: 0 })).toBeNull();
    expect(validateClientMessage({ type: 'move', x: 0, y: 0 })).toBeNull();
  });

  it('rejects invalid skill slot / capture / kick / debug fields', () => {
    expect(validateClientMessage({ type: 'skill', slot: 'special' })).toBeNull();
    expect(validateClientMessage({ type: 'skill' })).toBeNull();
    expect(validateClientMessage({ type: 'capture', targetId: 7 })).toBeNull();
    expect(validateClientMessage({ type: 'capture' })).toBeNull();
    expect(validateClientMessage({ type: 'kick', targetId: null })).toBeNull();
    expect(validateClientMessage({ type: 'debug_end', result: 'draw' })).toBeNull();
    expect(validateClientMessage({ type: 'debug_skill', skill: 42 })).toBeNull();
  });

  it('debug_skill only requires a string (catalog check intentionally omitted)', () => {
    expect(validateClientMessage({ type: 'debug_skill', skill: 'toString' })).toEqual({
      type: 'debug_skill',
      skill: 'toString',
    });
    expect(validateClientMessage({ type: 'debug_skill', skill: 'not-a-skill' })).toEqual({
      type: 'debug_skill',
      skill: 'not-a-skill',
    });
  });
});
