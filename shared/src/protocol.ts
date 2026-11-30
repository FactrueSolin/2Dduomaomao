import type { Role } from './rules';
import type { CombatSkill, SkillKind } from './skills';

export type Phase = 'lobby' | 'playing' | 'ended';
export type RoundResult = 'seeker_win' | 'hiders_win';

/** Full per-player state. Broadcast to everyone without filtering. */
export interface PlayerState {
  id: string;
  name: string;
  role: Role;
  x: number;
  y: number;
  /** Facing, radians. */
  dir: number;
  captured: boolean;
  connected: boolean;
  /** Server-time ms until which the ESCAPE-slot (O) skill window is active
   * (hider no-trail / seeker eagle-eye; 0 = inactive). */
  skillUntil: number;
  /** Server-time ms when the escape-slot skill comes off cooldown. */
  skillReadyAt: number;
  /** Hider combat skill drawn for the ATTACK slot (I) this round
   * (null for seekers / between rounds). */
  attackSkill: CombatSkill | null;
  /** Server-time ms until which the attack-slot effect window is active
   * (haste; 0 = inactive or instant skill). */
  attackUntil: number;
  /** Server-time ms when the attack-slot skill comes off cooldown. */
  attackReadyAt: number;
  /** Seeker only: server-time ms until which the blind debuff shrinks vision
   * to the capture circle (0 = not blinded). Outranks the eagle-eye skill. */
  blindUntil: number;
  /** Seeker only: server-time ms until which the slow debuff applies (0 = none). */
  slowUntil: number;
}

export interface RoundState {
  phase: Phase;
  /** Server-time ms when movement unlocks (start countdown ends). */
  startsAt: number;
  /** Server-time ms when the round timer expires. */
  endsAt: number;
  result: RoundResult | null;
  roundId: number;
}

export interface Snapshot {
  type: 'snapshot';
  serverTime: number;
  room: string;
  /** First joiner; transfers to the next member (join order) when the host leaves. */
  hostId: string | null;
  players: PlayerState[];
  round: RoundState;
}

export type ClientMessage =
  | { type: 'join'; name: string; preferRole?: Role; resumeId?: string; preferCombat?: CombatSkill }
  | { type: 'move'; x: number; y: number; dir: number }
  | { type: 'start' }
  | { type: 'toLobby' }
  /** Fire the skill bound to a semantic slot: escape (O) for both roles,
   * attack (I) for the hider's drawn combat skill. Seeker attack = capture. */
  | { type: 'skill'; slot: 'attack' | 'escape' }
  | { type: 'capture'; targetId: string }
  /** Host-only: remove a member immediately; the member may rejoin afterwards. */
  | { type: 'kick'; targetId: string }
  /** Voluntary exit: free the seat at once and return to the join screen. */
  | { type: 'leave' }
  /** DEBUG_ROLES=1 only: settle the round immediately (screenshot script). */
  | { type: 'debug_end'; result: RoundResult }
  /** DEBUG_ROLES=1 only: force a hider's combat skill and reset its cooldown
   * (screenshot script choreography). */
  | { type: 'debug_skill'; skill: CombatSkill };

export type GameEvent =
  | {
      type: 'skill';
      playerId: string;
      kind: SkillKind;
      until: number;
      readyAt: number;
      /** Blind/slow only: whether the cast hit the seeker (false = whiffed). */
      hit?: boolean;
      /** Blink/bond only: the server-authoritative landing position. */
      teleport?: { x: number; y: number };
      /** Bond only: the teammate teleported to (for the announcement). */
      targetId?: string;
    }
  | { type: 'capture'; seekerId: string; targetId: string }
  | { type: 'round_start'; roundId: number; endsAt: number; seekerId: string }
  | { type: 'round_end'; result: RoundResult }
  | { type: 'player_joined'; playerId: string; name: string }
  | { type: 'player_left'; playerId: string }
  | { type: 'player_kicked'; playerId: string }
  | { type: 'player_disconnected'; playerId: string }
  | { type: 'player_reconnected'; playerId: string };

export type ServerMessage =
  | { type: 'welcome'; playerId: string; room: string; snapshot: Snapshot }
  | Snapshot
  | { type: 'event'; event: GameEvent }
  /** Seat removed (kicked / left): the client returns to the join screen and
   * may rejoin; unlike a fatal error this is not a permanent block. */
  | { type: 'removed'; message: string }
  /** fatal=true: resume rejected (seat still live); stop auto-reconnect. */
  | { type: 'error'; message: string; fatal?: boolean };
