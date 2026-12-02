import { randomUUID } from 'node:crypto';
import {
  RULES,
  WORLD_W,
  WORLD_H,
  COMBAT_SKILLS,
  SEEKER_ATTACK_SKILLS,
  attackDefFor,
  dealCombatSkills,
  escapeSkillFor,
  hasLineOfSight,
  blinkLanding,
  bondLanding,
  bondTargetFor,
  randomSeekerAttackSkill,
  circleHitsWall,
  drawSpawns,
  randomFloorPoint,
  type AttackSkill,
  type ClientMessage,
  type CombatSkill,
  type GameEvent,
  type PlayerState,
  type Point,
  type RoundResult,
  type RoundState,
  type SeekerAttackSkill,
  type ServerMessage,
  type SkillDef,
  type Snapshot,
} from '@hideseek/shared';
import type { Bus } from './bus';

export type RoomInput = { clientId: string; msg: ClientMessage | { type: 'disconnect' } };
/** close=true asks the gateway to drop the target socket after delivering msg. */
export type RoomOutput = { to?: string; msg: ServerMessage; close?: boolean };

interface Player extends PlayerState {
  /** Secret resume credential, stable for the seat's lifetime. Sent only in
   * welcome to the owning socket; never broadcast in snapshots. */
  resumeToken: string;
  preferRole?: 'seeker' | 'hider';
  /** DEBUG_ROLES only: requested attack skill for deterministic screenshots
   * (interpreted against the player's role catalog at round start). */
  preferCombat?: AttackSkill;
  /** DEBUG_ROLES only: requested spawn point, honored at round start. */
  preferSpawn?: Point;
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
    this.unsubscribe = bus.subscribe<RoomInput>(`room.${code}.in`, (input) => {
      // Defense in depth: the gateway validates messages, but an unexpected
      // handler error must never escape back into the ws callback (which would
      // crash the whole process). Log and swallow instead.
      try {
        this.handle(input);
      } catch (err) {
        console.error(`[room ${this.code}] message handler error:`, err);
      }
    });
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
        attackSkill: p.attackSkill,
        attackUntil: p.attackUntil,
        attackReadyAt: p.attackReadyAt,
        blindUntil: p.blindUntil,
        slowUntil: p.slowUntil,
      })),
      round: { ...this.round },
    };
  }

  private handle({ clientId, msg }: RoomInput): void {
    switch (msg.type) {
      case 'join':
        return this.join(
          clientId,
          msg.name,
          msg.preferRole,
          msg.resumeId,
          msg.resumeToken,
          msg.preferCombat,
          msg.preferSpawn,
        );
      case 'disconnect':
        return this.disconnect(clientId);
      case 'debug_end':
        return this.debugEnd(msg.result);
      case 'debug_skill':
        return this.debugSkill(clientId, msg.skill);
      case 'move':
        return this.move(clientId, msg.x, msg.y, msg.dir);
      case 'start':
        return this.start(clientId);
      case 'toLobby':
        return this.toLobby();
      case 'skill':
        return this.skill(clientId, msg.slot);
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
    resumeToken?: string,
    preferCombat?: AttackSkill,
    preferSpawn?: Point,
  ): void {
    // Reconnect resume: reattach a dropped player inside the grace window,
    // keeping id/role/position. Allowed mid-round (unlike a fresh join).
    // The public resumeId alone is NOT enough — the secret resumeToken issued
    // in welcome must match, otherwise anyone could hijack a dropped seat
    // (including the host's). Every rejection is fatal: retrying cannot help.
    if (resumeId) {
      const existing = this.players.get(resumeId);
      if (existing && !existing.connected) {
        if (resumeToken !== existing.resumeToken) {
          return this.publish(
            { type: 'error', message: '重连凭证无效，请重新加入', fatal: true, code: 'bad-token' },
            clientId,
          );
        }
        this.sockets.set(clientId, resumeId);
        existing.connected = true;
        existing.disconnectedAt = 0;
        this.publish(
          {
            type: 'welcome',
            playerId: resumeId,
            room: this.code,
            resumeToken: existing.resumeToken,
            snapshot: this.snapshot(),
          },
          clientId,
        );
        this.event({ type: 'player_reconnected', playerId: resumeId });
        return;
      }
      if (existing) {
        return this.publish(
          { type: 'error', message: '该玩家仍在线，无法重复重连', fatal: true, code: 'seat-live' },
          clientId,
        );
      }
      // Unknown id (grace expired or server restarted): the seat is gone for
      // good. Do NOT fall through to a fresh join — the client asked to resume
      // a specific seat and must be told it expired.
      return this.publish(
        { type: 'error', message: '席位已过期，请重新加入', fatal: true, code: 'seat-expired' },
        clientId,
      );
    }
    if (this.sockets.has(clientId)) return;
    if (this.round.phase === 'playing') {
      return this.publish({ type: 'error', message: '回合进行中，无法加入' }, clientId);
    }
    if (this.players.size >= MAX_PLAYERS) {
      return this.publish({ type: 'error', message: '房间已满（最多 6 人）' }, clientId);
    }
    const name = (rawName || '').trim().slice(0, 16) || `玩家${this.players.size + 1}`;
    const token = randomUUID();
    // Lobby placeholder seat: any walkable point; the round start rerolls it.
    const seat = randomFloorPoint();
    const player: Player = {
      id: clientId,
      resumeToken: token,
      name,
      role: 'hider',
      x: seat.x,
      y: seat.y,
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
      disconnectedAt: 0,
      preferRole: this.debugRoles ? preferRole : undefined,
      preferCombat: this.debugRoles ? preferCombat : undefined,
      preferSpawn: this.debugRoles ? preferSpawn : undefined,
    };
    this.players.set(clientId, player);
    this.sockets.set(clientId, clientId);
    this.hostId ??= clientId;
    this.publish(
      { type: 'welcome', playerId: clientId, room: this.code, resumeToken: token, snapshot: this.snapshot() },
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
    const hiders = players.filter((p) => p !== seeker);
    // Fresh random draw every round: seeker AND hiders appear at unpredictable
    // walkable tiles; every hider > RULES.minSpawnDistancePx (10× capture
    // range) from the seeker. Hider↔hider distance is unconstrained.
    const spawns = drawSpawns(hiders.length);
    // Unique draw per round: no two hiders share a combat skill. Debug
    // preferences are honored when still available (screenshot determinism).
    const deals = dealCombatSkills(
      hiders.map((p) =>
        this.debugRoles && p.preferCombat && Object.hasOwn(COMBAT_SKILLS, p.preferCombat)
          ? (p.preferCombat as CombatSkill)
          : null,
      ),
    );
    // The seeker draws ONE attack skill from the seeker pool (debug preference
    // honored when it names a seeker skill).
    const seekerDraw: SeekerAttackSkill =
      this.debugRoles &&
      seeker.preferCombat &&
      Object.hasOwn(SEEKER_ATTACK_SKILLS, seeker.preferCombat)
        ? (seeker.preferCombat as SeekerAttackSkill)
        : randomSeekerAttackSkill();
    for (const p of players) {
      p.captured = false;
      p.skillUntil = 0;
      p.skillReadyAt = 0;
      p.attackUntil = 0;
      p.attackReadyAt = 0;
      p.blindUntil = 0;
      p.slowUntil = 0;
      p.attackSkill = null;
      p.dir = 0;
      if (p === seeker) {
        p.role = 'seeker';
        // O stays 众神之父赐我视野, P stays capture; I gets the drawn skill.
        p.attackSkill = seekerDraw;
        p.x = spawns.seeker.x;
        p.y = spawns.seeker.y;
      } else {
        p.role = 'hider';
        // Every hider keeps 无痕 on O; the ATTACK slot gets its dealt skill.
        p.attackSkill = deals[hiders.indexOf(p)];
        const spawn = spawns.hiders[hiders.indexOf(p)];
        p.x = spawn.x;
        p.y = spawn.y;
      }
      // DEBUG_ROLES: a requested spawn pins this seat for deterministic
      // debugging (screenshot camera positions). Only walkable points are
      // honored (out-of-bounds reads as wall); anything else keeps the draw.
      // Pins intentionally bypass the distance rule — fixtures own their layout.
      const pin = p.preferSpawn;
      if (pin && !circleHitsWall(pin.x, pin.y, RULES.playerRadius)) {
        p.x = pin.x;
        p.y = pin.y;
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

  /** Any member may return the room to the lobby — this is intentional design,
   * unlike the host-only start/kick controls. Behavior is unchanged. */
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
      p.attackSkill = null;
      p.attackUntil = 0;
      p.attackReadyAt = 0;
      p.blindUntil = 0;
      p.slowUntil = 0;
    }
  }

  /**
   * Skill arbitration, per semantic slot. The server owns everything that must
   * be globally consistent: cooldowns, effect windows, blind/slow debuffs on
   * the seeker (hit = range + LOS from authoritative positions) and teleport
   * landings. Clients render the outcome from the snapshot/event stream.
   *   escape (O): hider 无痕 (always) / seeker 众神之父赐我视野
   *   attack (I): EITHER role's drawn attack skill (hider combat skills /
   *               seeker 黑夜降临·君临天下). Seeker capture is `capture` (P).
   */
  private skill(clientId: string, slot: 'attack' | 'escape'): void {
    const player = this.playerFor(clientId);
    const now = Date.now();
    if (!player || this.round.phase !== 'playing') return;
    if (now < this.round.startsAt) return; // countdown lock
    if (player.captured) return;

    if (slot === 'escape') {
      const def = escapeSkillFor(player.role);
      if (now < player.skillReadyAt) return;
      player.skillUntil = now + def.durationMs;
      player.skillReadyAt = now + def.cooldownMs;
      this.event({
        type: 'skill',
        playerId: player.id,
        kind: def.kind,
        until: player.skillUntil,
        readyAt: player.skillReadyAt,
      });
      return;
    }

    const def = attackDefFor(player.role, player.attackSkill);
    if (!def) return;
    if (now < player.attackReadyAt) return;

    let hit: boolean | undefined;
    let teleport: { x: number; y: number } | undefined;
    let bondTargetId: string | undefined;
    switch (def.kind) {
      case 'haste':
      case 'nightfall':
      case 'dominion':
        // Caster/global effect windows: haste speeds the hider, nightfall
        // speeds the seeker + darkens every hider, dominion freezes hiders.
        player.attackUntil = now + def.durationMs;
        break;
      case 'blind':
      case 'slow': {
        // Can whiff: out of range or behind a wall still consumes the cooldown.
        const seeker = [...this.players.values()].find((p) => p.role === 'seeker');
        hit =
          !!seeker &&
          Math.hypot(seeker.x - player.x, seeker.y - player.y) <= (def.rangePx ?? 0) &&
          hasLineOfSight(player, seeker);
        if (hit && seeker) {
          if (def.kind === 'blind') seeker.blindUntil = now + def.durationMs;
          else seeker.slowUntil = now + def.durationMs;
        }
        break;
      }
      case 'blink':
        teleport = blinkLanding(player.x, player.y, player.dir, def.rangePx ?? 0);
        player.x = teleport.x;
        player.y = teleport.y;
        break;
      case 'bond': {
        // Cannot whiff: no teammate in range -> no cast, no cooldown.
        const target = bondTargetFor(player.id, player, [...this.players.values()]);
        if (!target) return;
        teleport = bondLanding(target, player);
        player.x = teleport.x;
        player.y = teleport.y;
        bondTargetId = target.id;
        break;
      }
    }
    player.attackReadyAt = now + def.cooldownMs;
    this.event({
      type: 'skill',
      playerId: player.id,
      kind: def.kind,
      until: player.attackUntil,
      readyAt: player.attackReadyAt,
      hit,
      teleport,
      targetId: bondTargetId,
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

  /** Screenshot-only hook (DEBUG_ROLES=1): force the player's attack skill
   * (from their role's catalog) and reset its cooldown so each skill can be
   * choreographed within one round. */
  private debugSkill(clientId: string, skill: AttackSkill): void {
    if (!this.debugRoles) return;
    const player = this.playerFor(clientId);
    if (!player || this.round.phase !== 'playing') return;
    const catalog: Record<string, SkillDef> =
      player.role === 'seeker' ? SEEKER_ATTACK_SKILLS : COMBAT_SKILLS;
    if (!catalog[skill]) return;
    player.attackSkill = skill;
    player.attackUntil = 0;
    player.attackReadyAt = 0;
  }
}
