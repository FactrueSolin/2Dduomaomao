import type { Role } from './rules';
import type { AttackSkill, SkillKind } from './skills';
import type { Point } from './map';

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
  /** Attack skill drawn for the ATTACK slot (I) this round, from the role's
   * pool (hider: COMBAT_SKILLS / seeker: SEEKER_ATTACK_SKILLS; null between
   * rounds). */
  attackSkill: AttackSkill | null;
  /** Server-time ms until which the attack-slot effect window is active
   * (haste / nightfall / dominion; 0 = inactive or instant skill). */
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
  | {
      type: 'join';
      name: string;
      preferRole?: Role;
      resumeId?: string;
      /** Secret issued in welcome; must match the seat's token to resume it.
       * The client persists it per room in sessionStorage (per tab, survives
       * reloads) so a page refresh keeps the same seat. Never broadcast in
       * snapshots. */
      resumeToken?: string;
      preferCombat?: AttackSkill;
      /** DEBUG_ROLES only: requested spawn point, honored at round start for
       * deterministic debugging (the screenshot bots pin their seats via the
       * URL `spawn=x,y`). Ignored unless debug roles are enabled; the server
       * only honors walkable points and falls back to the random draw else. */
      preferSpawn?: Point;
    }
  | { type: 'move'; x: number; y: number; dir: number }
  | { type: 'start' }
  | { type: 'toLobby' }
  /** Fire the skill bound to a semantic slot: escape (O) for both roles,
   * attack (I) for EITHER role's drawn attack skill. Seeker capture is the
   * separate `capture` message, fired from the P slot. */
  | { type: 'skill'; slot: 'attack' | 'escape' }
  | { type: 'capture'; targetId: string }
  /** Host-only: remove a member immediately; the member may rejoin afterwards. */
  | { type: 'kick'; targetId: string }
  /** Voluntary exit: free the seat at once and return to the join screen. */
  | { type: 'leave' }
  /** DEBUG_ROLES=1 only: settle the round immediately (screenshot script). */
  | { type: 'debug_end'; result: RoundResult }
  /** DEBUG_ROLES=1 only: force the player's attack skill (role-appropriate
   * catalog) and reset its cooldown (screenshot script choreography). */
  | { type: 'debug_skill'; skill: AttackSkill };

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
  | {
      type: 'welcome';
      playerId: string;
      room: string;
      /** Secret resume credential for this seat (stable for its lifetime).
       * Sent only to the owning socket; required, with resumeId, to resume. */
      resumeToken: string;
      snapshot: Snapshot;
    }
  | Snapshot
  | { type: 'event'; event: GameEvent }
  /** Seat removed (kicked / left): the client returns to the join screen and
   * may rejoin; unlike a fatal error this is not a permanent block. */
  | { type: 'removed'; message: string }
  /** fatal=true: the request can never succeed by retrying (resume rejected:
   * seat still live / wrong token / seat expired; invalid room; server full).
   * The client stops auto-reconnect and returns to the join screen. */
  | {
      type: 'error';
      message: string;
      fatal?: boolean;
      /** Machine-readable reason on fatal errors. 'seat-live' means the
       * server still sees the seat connected (disconnect race): keep the
       * saved session; every other code invalidates it. */
      code?: 'seat-live' | 'bad-token' | 'seat-expired' | 'invalid-room' | 'server-full';
    };
