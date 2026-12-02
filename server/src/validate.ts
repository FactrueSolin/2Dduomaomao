import {
  COMBAT_SKILLS,
  SEEKER_ATTACK_SKILLS,
  type AttackSkill,
  type ClientMessage,
  type Role,
} from '@hideseek/shared';

/**
 * Gateway-side validation for parsed client messages. Anything malformed
 * returns null and is silently dropped — it never reaches a Room, so a bad
 * payload can neither crash the process nor mutate room state.
 *
 * Field checks mirror the ClientMessage contract in shared/protocol.ts.
 * debug_skill intentionally only checks that `skill` is a string: the debug
 * hook's catalog/prototype-chain behavior is unchanged by decision.
 */

const isString = (v: unknown): v is string => typeof v === 'string';
const isFiniteNumber = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);
const isRole = (v: unknown): v is Role => v === 'seeker' || v === 'hider';
const isAttackSkill = (v: unknown): v is AttackSkill =>
  isString(v) && (Object.hasOwn(COMBAT_SKILLS, v) || Object.hasOwn(SEEKER_ATTACK_SKILLS, v));

export function validateClientMessage(msg: unknown): ClientMessage | null {
  if (typeof msg !== 'object' || msg === null || Array.isArray(msg)) return null;
  const m = msg as Record<string, unknown>;
  switch (m.type) {
    case 'join': {
      if (!isString(m.name)) return null;
      const join: Extract<ClientMessage, { type: 'join' }> = { type: 'join', name: m.name };
      if (m.preferRole !== undefined) {
        if (!isRole(m.preferRole)) return null;
        join.preferRole = m.preferRole;
      }
      if (m.resumeId !== undefined) {
        if (!isString(m.resumeId)) return null;
        join.resumeId = m.resumeId;
      }
      if (m.resumeToken !== undefined) {
        if (!isString(m.resumeToken)) return null;
        join.resumeToken = m.resumeToken;
      }
      if (m.preferCombat !== undefined) {
        if (!isAttackSkill(m.preferCombat)) return null;
        join.preferCombat = m.preferCombat;
      }
      if (m.preferSpawn !== undefined) {
        const p = m.preferSpawn;
        if (typeof p !== 'object' || p === null) return null;
        const { x, y } = p as Record<string, unknown>;
        if (!isFiniteNumber(x) || !isFiniteNumber(y)) return null;
        join.preferSpawn = { x, y };
      }
      return join;
    }
    case 'move':
      if (!isFiniteNumber(m.x) || !isFiniteNumber(m.y) || !isFiniteNumber(m.dir)) return null;
      return { type: 'move', x: m.x, y: m.y, dir: m.dir };
    case 'skill':
      if (m.slot === 'attack' || m.slot === 'escape') return { type: 'skill', slot: m.slot };
      return null;
    case 'capture':
      if (!isString(m.targetId)) return null;
      return { type: 'capture', targetId: m.targetId };
    case 'kick':
      if (!isString(m.targetId)) return null;
      return { type: 'kick', targetId: m.targetId };
    case 'debug_end':
      if (m.result === 'seeker_win' || m.result === 'hiders_win') {
        return { type: 'debug_end', result: m.result };
      }
      return null;
    case 'debug_skill':
      // String-only on purpose (no catalog lookup): see file header.
      if (!isString(m.skill)) return null;
      return { type: 'debug_skill', skill: m.skill as AttackSkill };
    case 'start':
      return { type: 'start' };
    case 'toLobby':
      return { type: 'toLobby' };
    case 'leave':
      return { type: 'leave' };
    default:
      return null;
  }
}
