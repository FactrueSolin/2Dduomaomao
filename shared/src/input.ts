import type { Role } from './rules';

/**
 * Function-key layout as an architectural reservation.
 *
 * Movement stays on WASD / arrows. The three function keys I / O / P are
 * reserved semantic ability slots, so future skills slot in by category without
 * rethinking the key layout or scattering hardcoded key codes:
 *
 *   I = attack-type  (攻击类)   — the attack skill randomly drawn each round
 *                                 for EITHER role (hider: one of five combat
 *                                 skills; seeker: one of the seeker attack
 *                                 skills, e.g. 黑夜降临/君临天下)
 *   O = escape-type  (逃跑类)   — hider 无痕 (always available) /
 *                                 seeker 众神之父赐我视野
 *   P = special      (特殊)     — seeker 捕捉 / hider reserved (unbound)
 *
 * `ROLE_ABILITIES` is the single source of truth for which ability each role
 * fires from each slot; `null` means the slot is reserved/unbound for that role.
 */
export type FunctionSlot = 'attack' | 'escape' | 'special';

/** Abilities a slot can fire. */
export type AbilityAction = 'capture' | 'escapeSkill' | 'attackSkill';

export interface FunctionKey {
  /** KeyboardEvent.code */
  code: string;
  /** Short display label shown on buttons / hints. */
  label: string;
  /** Semantic category of the reserved slot. */
  semantic: string;
}

export const FUNCTION_KEYS: Record<FunctionSlot, FunctionKey> = {
  attack: { code: 'KeyI', label: 'I', semantic: '攻击类' },
  escape: { code: 'KeyO', label: 'O', semantic: '逃跑类' },
  special: { code: 'KeyP', label: 'P', semantic: '特殊' },
};

export const ROLE_ABILITIES: Record<Role, Record<FunctionSlot, AbilityAction | null>> = {
  seeker: { attack: 'attackSkill', escape: 'escapeSkill', special: 'capture' },
  hider: { attack: 'attackSkill', escape: 'escapeSkill', special: null },
};

const CODE_TO_SLOT: Record<string, FunctionSlot> = Object.fromEntries(
  (Object.keys(FUNCTION_KEYS) as FunctionSlot[]).map((slot) => [FUNCTION_KEYS[slot].code, slot]),
);

/** Reverse lookup: a keyboard code -> its reserved slot, or null if not a function key. */
export function slotForCode(code: string): FunctionSlot | null {
  return CODE_TO_SLOT[code] ?? null;
}

/** The ability a role fires from a keyboard code, or null for reserved/unbound keys. */
export function abilityFor(role: Role, code: string): AbilityAction | null {
  const slot = slotForCode(code);
  return slot ? ROLE_ABILITIES[role][slot] : null;
}
