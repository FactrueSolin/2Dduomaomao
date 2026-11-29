import type { Role } from './rules';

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
  /** Server-time ms until which the no-trail skill is active (0 = inactive). */
  skillUntil: number;
  /** Server-time ms when the skill comes off cooldown. */
  skillReadyAt: number;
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
  | { type: 'join'; name: string; preferRole?: Role; resumeId?: string }
  | { type: 'move'; x: number; y: number; dir: number }
  | { type: 'start' }
  | { type: 'toLobby' }
  | { type: 'skill' }
  | { type: 'capture'; targetId: string }
  /** Host-only: remove a member immediately; the member may rejoin afterwards. */
  | { type: 'kick'; targetId: string }
  /** Voluntary exit: free the seat at once and return to the join screen. */
  | { type: 'leave' }
  /** DEBUG_ROLES=1 only: settle the round immediately (screenshot script). */
  | { type: 'debug_end'; result: RoundResult };

export type GameEvent =
  | { type: 'skill'; playerId: string; until: number; readyAt: number }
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
