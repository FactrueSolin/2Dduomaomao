import {
  RULES,
  SPAWNS,
  WORLD_W,
  WORLD_H,
  skillCooldownFor,
  skillDurationFor,
  type ClientMessage,
  type GameEvent,
  type PlayerState,
  type RoundResult,
  type RoundState,
  type ServerMessage,
  type Snapshot,
} from '@hideseek/shared';
import type { Bus } from './bus';

export type RoomInput = { clientId: string; msg: ClientMessage | { type: 'disconnect' } };
/** close=true asks the gateway to drop the target socket after delivering msg. */
export type RoomOutput = { to?: string; msg: ServerMessage; close?: boolean };

interface Player extends PlayerState {
  preferRole?: 'seeker' | 'hider';
  /** Server-time ms when the socket dropped (0 while connected). */
  disconnectedAt: number;
}

const MAX_PLAYERS = RULES.maxHiders + 1;

/**
 * One game room. The server is a thin relay: clients own movement, vision,
 * trails and capture detection. The room owns only what must be globally
 * consistent: membership, roles, the round clock, skill timestamps and the
 * captured list. Everything is fanned out through the pub/sub bus.
 */
export class Room {
  private players = new Map<string, Player>();
  /** Live socket id -> player id (the two differ after a reconnect resume). */
  private sockets = new Map<string, string>();
  /** First joiner; transfers to the next member (join order) when removed. */
  private hostId: string | null = null;
  private round: RoundState = {
    phase: 'lobby',
    startsAt: 0,
    endsAt: 0,
    result: null,
    roundId: 0,
  };
  private unsubscribe: () => void;
  private timer: NodeJS.Timeout;
  private debugRoles: boolean;

  constructor(
    public readonly code: string,
    private bus: Bus,
    opts: { debugRoles?: boolean } = {},
  ) {
    this.debugRoles = opts.debugRoles ?? false;
    this.unsubscribe = bus.subscribe<RoomInput>(`room.${code}.in`, (input) =>
      this.handle(input),
    );
    this.timer = setInterval(() => this.tick(), 1000 / RULES.broadcastHz);
  }

  get playerCount(): number {
    return this.players.size;
  }

  dispose(): void {
    clearInterval(this.timer);
    this.unsubscribe();
  }

  private publish(msg: ServerMessage, to?: string, close?: boolean): void {
    this.bus.publish<RoomOutput>(`room.${this.code}.out`, { to, msg, close });
  }

  private event(event: GameEvent): void {
    this.publish({ type: 'event', event });
  }

  private snapshot(): Snapshot {
    return {
      type: 'snapshot',
      serverTime: Date.now(),
      room: this.code,
      hostId: this.hostId,
      players: [...this.players.values()].map((p) => ({
        id: p.id,
        name: p.name,
        role: p.role,
        x: p.x,
        y: p.y,
        dir: p.dir,
        captured: p.captured,
        connected: p.connected,
        skillUntil: p.skillUntil,
        skillReadyAt: p.skillReadyAt,
      })),
      round: { ...this.round },
    };
  }

  private handle({ clientId, msg }: RoomInput): void {
    switch (msg.type) {
      case 'join':
        return this.join(clientId, msg.name, msg.preferRole, msg.resumeId);
      case 'disconnect':
        return this.disconnect(clientId);
      case 'debug_end':
        return this.debugEnd(msg.result);
      case 'move':
        return this.move(clientId, msg.x, msg.y, msg.dir);
      case 'start':
        return this.start(clientId);
      case 'toLobby':
        return this.toLobby();
      case 'skill':
        return this.skill(clientId);
      case 'capture':
        return this.capture(clientId, msg.targetId);
      case 'kick':
        return this.kick(clientId, msg.targetId);
      case 'leave':
        return this.leave(clientId);
    }
  }

  private playerFor(clientId: string): Player | undefined {
    const id = this.sockets.get(clientId);
    return id ? this.players.get(id) : undefined;
  }

  /** Current live socket of a player (differs from the player id after resume). */
  private socketFor(playerId: string): string | undefined {
    for (const [sock, pid] of this.sockets) {
      if (pid === playerId) return sock;
    }
    return undefined;
  }

  private join(
    clientId: string,
    rawName: string,
    preferRole?: 'seeker' | 'hider',
    resumeId?: string,
  ): void {
    // Reconnect resume: reattach a dropped player inside the grace window,
    // keeping id/role/position. Allowed mid-round (unlike a fresh join).
    if (resumeId) {
      const existing = this.players.get(resumeId);
      if (existing && !existing.connected) {
        this.sockets.set(clientId, resumeId);
        existing.connected = true;
        existing.disconnectedAt = 0;
        this.publish(
          { type: 'welcome', playerId: resumeId, room: this.code, snapshot: this.snapshot() },
          clientId,
        );
        this.event({ type: 'player_reconnected', playerId: resumeId });
        return;
      }
      if (existing) {
        return this.publish(
          { type: 'error', message: '该玩家仍在线，无法重复重连', fatal: true },
          clientId,
        );
      }
      // Unknown or grace-expired id: fall through to a fresh join.
    }
    if (this.sockets.has(clientId)) return;
    if (this.round.phase === 'playing') {
      return this.publish({ type: 'error', message: '回合进行中，无法加入' }, clientId);
    }
    if (this.players.size >= MAX_PLAYERS) {
      return this.publish({ type: 'error', message: '房间已满（最多 6 人）' }, clientId);
    }
    const name = (rawName || '').trim().slice(0, 16) || `玩家${this.players.size + 1}`;
    const player: Player = {
      id: clientId,
      name,
      role: 'hider',
      x: SPAWNS.seeker.x,
      y: SPAWNS.seeker.y,
      dir: 0,
      captured: false,
      connected: true,
      skillUntil: 0,
      skillReadyAt: 0,
      disconnectedAt: 0,
      preferRole: this.debugRoles ? preferRole : undefined,
    };
    this.players.set(clientId, player);
    this.sockets.set(clientId, clientId);
    this.hostId ??= clientId;
    this.publish(
      { type: 'welcome', playerId: clientId, room: this.code, snapshot: this.snapshot() },
      clientId,
    );
    this.event({ type: 'player_joined', playerId: clientId, name });
  }

  /** Socket dropped: keep the seat for the reconnect grace window. */
  private disconnect(clientId: string): void {
    const playerId = this.sockets.get(clientId);
    this.sockets.delete(clientId);
    const player = playerId ? this.players.get(playerId) : undefined;
    if (!player || !player.connected) return;
    player.connected = false;
    player.disconnectedAt = Date.now();
    this.event({ type: 'player_disconnected', playerId: player.id });
  }

  /** Grace expired (or explicit removal): free the seat and settle the round. */
  private removePlayer(player: Player, reason: 'left' | 'kicked' = 'left'): void {
    this.players.delete(player.id);
    this.event(
      reason === 'kicked'
        ? { type: 'player_kicked', playerId: player.id }
        : { type: 'player_left', playerId: player.id },
    );
    // Host seat passes to the longest-standing remaining member (Map keeps
    // join order; a reconnect resume never reorders it).
    if (this.hostId === player.id) {
      this.hostId = this.players.keys().next().value ?? null;
    }
    if (this.round.phase === 'playing') {
      if (player.role === 'seeker') {
        this.endRound('hiders_win');
      } else if (!this.anyHiderFree()) {
        this.endRound('seeker_win');
      }
    }
    if (this.players.size === 0) {
      this.bus.publish(`room.${this.code}.empty`, {});
    }
  }

  /** Host-only: remove a member immediately. The member is not banned — the
   * client returns to the join screen and may rejoin with one click. */
  private kick(clientId: string, targetId: string): void {
    const host = this.playerFor(clientId);
    if (!host || host.id !== this.hostId) return;
    const target = this.players.get(targetId);
    if (!target || target.id === host.id) return;
    this.removeSeat(target, 'kicked', '你已被房主移出房间，可重新加入');
  }

  /** Voluntary exit: free the seat at once (no reconnect grace) and tell the
   * client to return to the join screen. Host exit transfers the host seat. */
  private leave(clientId: string): void {
    const player = this.playerFor(clientId);
    if (!player) return;
    this.removeSeat(player, 'left', '你已退出房间');
  }

  /** Shared removal path for kick/leave: notify the target socket, close it,
   * then free the seat. Sending before removePlayer means the closing socket
   * no longer receives the broadcast player_left/player_kicked event. */
  private removeSeat(player: Player, reason: 'left' | 'kicked', message: string): void {
    const sock = this.socketFor(player.id);
    if (sock) {
      // Forget the mapping first so the gateway's close-triggered disconnect
      // finds no seat to keep alive.
      this.sockets.delete(sock);
      this.publish({ type: 'removed', message }, sock, true);
    }
    this.removePlayer(player, reason);
  }

  private move(clientId: string, x: number, y: number, dir: number): void {
    const player = this.playerFor(clientId);
    if (!player || this.round.phase !== 'playing') return;
    if (Date.now() < this.round.startsAt) return; // start countdown: movement locked
    if (![x, y, dir].every(Number.isFinite)) return;
    player.x = Math.max(0, Math.min(WORLD_W, x));
    player.y = Math.max(0, Math.min(WORLD_H, y));
    player.dir = dir;
  }

  /** Host-only: opening a round (lobby 开始游戏 / ended 再来一局) is a room
   * control, like kick. Non-host requests are rejected with a toast-worthy
   * error; the client also disables the buttons for members. */
  private start(clientId: string): void {
    const player = this.playerFor(clientId);
    if (!player || player.id !== this.hostId) {
      return this.publish({ type: 'error', message: '只有房主可以开始游戏' }, clientId);
    }
    if (this.round.phase === 'playing') return;
    const players = [...this.players.values()];
    if (players.length < 2) {
      return this.publish({ type: 'error', message: '至少需要 2 名玩家才能开局' });
    }
    // Debug mode (screenshots) honors requested roles; otherwise pick randomly.
    let seeker = players.find((p) => p.preferRole === 'seeker');
    if (!seeker) seeker = players[Math.floor(Math.random() * players.length)];
    // Farthest-first assignment makes the seeker/hider spawn distance an
    // enforced invariant (RULES.minSpawnDistancePx), not importer luck.
    const hiderSpawns = [...SPAWNS.hiders].sort(
      (a, b) =>
        Math.hypot(b.x - SPAWNS.seeker.x, b.y - SPAWNS.seeker.y) -
        Math.hypot(a.x - SPAWNS.seeker.x, a.y - SPAWNS.seeker.y),
    );
    let hiderIndex = 0;
    for (const p of players) {
      p.captured = false;
      p.skillUntil = 0;
      p.skillReadyAt = 0;
      p.dir = 0;
      if (p === seeker) {
        p.role = 'seeker';
        p.x = SPAWNS.seeker.x;
        p.y = SPAWNS.seeker.y;
      } else {
        p.role = 'hider';
        const spawn = hiderSpawns[hiderIndex++ % hiderSpawns.length];
        p.x = spawn.x;
        p.y = spawn.y;
      }
    }
    const startsAt = Date.now() + RULES.startCountdownMs;
    this.round = {
      phase: 'playing',
      startsAt,
      endsAt: startsAt + RULES.roundDurationMs,
      result: null,
      roundId: this.round.roundId + 1,
    };
    this.event({
      type: 'round_start',
      roundId: this.round.roundId,
      endsAt: this.round.endsAt,
      seekerId: seeker.id,
    });
  }

  private toLobby(): void {
    if (this.round.phase === 'playing') return;
    this.round = {
      phase: 'lobby',
      startsAt: 0,
      endsAt: 0,
      result: null,
      roundId: this.round.roundId,
    };
    for (const p of this.players.values()) {
      p.captured = false;
      p.skillUntil = 0;
      p.skillReadyAt = 0;
    }
  }

  private skill(clientId: string): void {
    const player = this.playerFor(clientId);
    const now = Date.now();
    if (!player || this.round.phase !== 'playing') return;
    if (now < this.round.startsAt) return; // countdown lock
    if (player.captured) return;
    // Both roles have a skill: hider = no-trail window, seeker = eagle-eye
    // (no fog + zoom-out). Per-role duration/cooldown arbitration.
    if (now < player.skillReadyAt) return;
    player.skillUntil = now + skillDurationFor(player.role);
    player.skillReadyAt = now + skillCooldownFor(player.role);
    this.event({
      type: 'skill',
      playerId: player.id,
      until: player.skillUntil,
      readyAt: player.skillReadyAt,
    });
  }

  private capture(seekerId: string, targetId: string): void {
    if (this.round.phase !== 'playing') return;
    const seeker = this.playerFor(seekerId);
    const target = this.players.get(targetId);
    if (!seeker || !target) return;
    if (seeker.role !== 'seeker' || target.role !== 'hider' || target.captured) return;
    // Distance/LOS are computed by the seeker's client (no anti-cheat by design);
    // the server only records the result so every client settles identically.
    target.captured = true;
    this.event({ type: 'capture', seekerId, targetId });
    if (!this.anyHiderFree()) this.endRound('seeker_win');
  }

  private anyHiderFree(): boolean {
    return [...this.players.values()].some((p) => p.role === 'hider' && !p.captured);
  }

  private endRound(result: RoundResult): void {
    if (this.round.phase !== 'playing') return;
    this.round.phase = 'ended';
    this.round.result = result;
    this.event({ type: 'round_end', result });
  }

  private tick(): void {
    const now = Date.now();
    if (this.round.phase === 'playing' && now >= this.round.endsAt) {
      this.endRound('hiders_win');
    }
    for (const p of [...this.players.values()]) {
      if (!p.connected && now - p.disconnectedAt >= RULES.reconnectGraceMs) {
        this.removePlayer(p);
      }
    }
    if (this.players.size > 0) {
      this.publish(this.snapshot());
    }
  }

  /** Screenshot-only hook (DEBUG_ROLES=1): settle the round immediately. */
  private debugEnd(result: RoundResult): void {
    if (!this.debugRoles) return;
    this.endRound(result);
  }
}
