import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COLS,
  ROWS,
  RULES,
  TILE,
  WORLD_W,
  circleHitsWall,
  isWallTile,
  type GameEvent,
  type ServerMessage,
  type Snapshot,
} from '@hideseek/shared';
import { Bus } from '../src/bus';
import { Room, type RoomInput, type RoomOutput } from '../src/room';

const rooms: Room[] = [];

type Seed = [id: string, name: string, preferRole: 'seeker' | 'hider'];

function setup(seed: Seed[] = [['a', 'A', 'seeker'], ['b', 'B', 'hider']]) {
  const bus = new Bus();
  const room = new Room('test', bus, { debugRoles: true });
  rooms.push(room);
  const out: ServerMessage[] = [];
  const outputs: RoomOutput[] = [];
  bus.subscribe<RoomOutput>('room.test.out', (o) => {
    outputs.push(o);
    out.push(o.msg);
  });
  const send = (clientId: string, msg: RoomInput['msg']) =>
    bus.publish<RoomInput>('room.test.in', { clientId, msg });
  const lastSnapshot = (): Snapshot | undefined =>
    [...out].reverse().find((m): m is Snapshot => m.type === 'snapshot');
  const welcomeFor = (clientId: string) =>
    outputs.find((o) => o.to === clientId && o.msg.type === 'welcome')?.msg as
      | Extract<ServerMessage, { type: 'welcome' }>
      | undefined;
  for (const [id, name, preferRole] of seed) {
    send(id, { type: 'join', name, preferRole });
  }
  return { send, lastSnapshot, outputs, welcomeFor };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const r of rooms.splice(0)) r.dispose();
  vi.useRealTimers();
});

describe('round start countdown', () => {
  it('locks movement for 5s and offsets the round timer accordingly', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    const snap = lastSnapshot()!;
    expect(snap.round.phase).toBe('playing');
    expect(snap.round.startsAt - Date.now()).toBe(RULES.startCountdownMs - 100);
    expect(snap.round.endsAt - snap.round.startsAt).toBe(RULES.roundDurationMs);

    // Movement reports during the countdown are rejected server-side.
    // Spawns are random now: read the actual seat from the snapshot and offset
    // toward the map interior so the target stays in world bounds.
    const b0 = lastSnapshot()!.players.find((p) => p.id === 'b')!;
    const dx = b0.x < WORLD_W / 2 ? 80 : -80;
    send('b', { type: 'move', x: b0.x + dx, y: b0.y, dir: 0 });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'b')!.x).toBe(b0.x);

    // After the countdown the same report is accepted.
    vi.setSystemTime(snap.round.startsAt + 1);
    send('b', { type: 'move', x: b0.x + dx, y: b0.y, dir: 0 });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'b')!.x).toBe(b0.x + dx);
  });

  it('grants the seeker the vision skill with a cooldown', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    vi.setSystemTime(lastSnapshot()!.round.startsAt + 1);
    send('a', { type: 'skill', slot: 'escape' });
    vi.advanceTimersByTime(100);
    const me = lastSnapshot()!.players.find((p) => p.id === 'a')!;
    expect(me.skillUntil - Date.now()).toBe(RULES.seekerSkillDurationMs - 100);
    send('a', { type: 'skill', slot: 'escape' }); // on cooldown: ignored
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'a')!.skillUntil).toBe(me.skillUntil);
  });

  it('gives each role its own skill duration and cooldown', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    vi.setSystemTime(lastSnapshot()!.round.startsAt + 1);
    send('b', { type: 'skill', slot: 'escape' }); // hider no-trail: 5s window / 20s cooldown
    send('a', { type: 'skill', slot: 'escape' }); // seeker: 3s window / 45s cooldown
    vi.advanceTimersByTime(100);
    const snap = lastSnapshot()!;
    const hider = snap.players.find((p) => p.id === 'b')!;
    const seeker = snap.players.find((p) => p.id === 'a')!;
    expect(hider.skillUntil - Date.now()).toBe(RULES.hiderSkillDurationMs - 100);
    expect(seeker.skillUntil - Date.now()).toBe(RULES.seekerSkillDurationMs - 100);
    expect(hider.skillReadyAt - Date.now()).toBe(RULES.hiderSkillCooldownMs - 100);
    expect(seeker.skillReadyAt - Date.now()).toBe(RULES.seekerSkillCooldownMs - 100);
  });

  it('ends the round for hiders when the timer expires', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    vi.setSystemTime(lastSnapshot()!.round.endsAt + 1);
    vi.advanceTimersByTime(100);
    const snap = lastSnapshot()!;
    expect(snap.round.phase).toBe('ended');
    expect(snap.round.result).toBe('hiders_win');
  });

  it('ends the round for the seeker once every hider is captured', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    vi.setSystemTime(lastSnapshot()!.round.startsAt + 1);
    const b0 = lastSnapshot()!.players.find((p) => p.id === 'b')!;
    const dx = b0.x < WORLD_W - 40 ? 20 : -20;
    send('a', { type: 'move', x: b0.x + dx, y: b0.y, dir: 0 });
    send('a', { type: 'capture', targetId: 'b' });
    vi.advanceTimersByTime(100);
    const snap = lastSnapshot()!;
    expect(snap.players.find((p) => p.id === 'b')!.captured).toBe(true);
    expect(snap.round.phase).toBe('ended');
    expect(snap.round.result).toBe('seeker_win');
  });
});

describe('reconnect grace window', () => {
  it('keeps a dropped player resumable and restores the same seat', () => {
    const { send, lastSnapshot, welcomeFor } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    vi.setSystemTime(lastSnapshot()!.round.startsAt + 1);
    const b0 = lastSnapshot()!.players.find((p) => p.id === 'b')!;
    const dx = b0.x < WORLD_W / 2 ? 40 : -40;
    send('b', { type: 'move', x: b0.x + dx, y: b0.y, dir: 0 });
    vi.advanceTimersByTime(100);
    const pos = lastSnapshot()!.players.find((p) => p.id === 'b')!;

    send('b', { type: 'disconnect' });
    vi.advanceTimersByTime(100);
    const dropped = lastSnapshot()!.players.find((p) => p.id === 'b')!;
    expect(dropped.connected).toBe(false);
    expect(dropped.x).toBe(pos.x);

    // New socket id, same player id: role/position survive the resume.
    send('b2', { type: 'join', name: 'B', resumeId: 'b', resumeToken: welcomeFor('b')!.resumeToken });
    vi.advanceTimersByTime(100);
    const resumed = lastSnapshot()!.players.find((p) => p.id === 'b')!;
    expect(resumed.connected).toBe(true);
    expect(resumed.x).toBe(pos.x);
    send('b2', { type: 'move', x: pos.x + 10, y: pos.y, dir: 0 });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'b')!.x).toBe(pos.x + 10);
  });

  it('removes the player and settles the round when the grace expires', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    send('b', { type: 'disconnect' });
    vi.advanceTimersByTime(RULES.reconnectGraceMs + 100);
    const snap = lastSnapshot()!;
    expect(snap.players.find((p) => p.id === 'b')).toBeUndefined();
    expect(snap.round.result).toBe('seeker_win');
  });

  it('hands hiders the win when the seeker never comes back', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    send('a', { type: 'disconnect' });
    vi.advanceTimersByTime(RULES.reconnectGraceMs + 100);
    expect(lastSnapshot()!.round.result).toBe('hiders_win');
  });
});

describe('random spawn draw', () => {
  it('seats a full room on walkable floor, every hider > minSpawnDistancePx from the seeker', () => {
    const { send, lastSnapshot } = setup();
    for (const id of ['c', 'd', 'e', 'f']) {
      send(id, { type: 'join', name: id.toUpperCase(), preferRole: 'hider' });
    }
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    const players = lastSnapshot()!.players;
    expect(players).toHaveLength(6);
    for (const p of players) {
      expect(circleHitsWall(p.x, p.y, RULES.playerRadius)).toBe(false);
    }
    // The rule is seeker↔hider only (10× capture range); hider↔hider is free.
    const seeker = players.find((p) => p.role === 'seeker')!;
    for (const h of players.filter((p) => p.role === 'hider')) {
      expect(Math.hypot(h.x - seeker.x, h.y - seeker.y)).toBeGreaterThan(
        RULES.minSpawnDistancePx,
      );
    }
  });

  it('rerolls every spawn between rounds (no fixed points)', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    const first = lastSnapshot()!.players.map((p) => `${p.x},${p.y}`);
    vi.setSystemTime(lastSnapshot()!.round.endsAt + 1);
    vi.advanceTimersByTime(100);
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    const second = lastSnapshot()!.players.map((p) => `${p.x},${p.y}`);
    expect(second).not.toEqual(first);
  });

  it('honors preferSpawn pins in debug mode; unwalkable pins fall back to the draw', () => {
    const { send, lastSnapshot } = setup([['a', 'A', 'seeker']]);
    const pin = adjacentFloorPair()[0];
    send('b', { type: 'join', name: 'B', preferRole: 'hider', preferSpawn: pin });
    send('c', { type: 'join', name: 'C', preferRole: 'hider', preferSpawn: { x: -50, y: -50 } });
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    const players = lastSnapshot()!.players;
    const b = players.find((p) => p.id === 'b')!;
    expect(b.x).toBe(pin.x);
    expect(b.y).toBe(pin.y);
    const c = players.find((p) => p.id === 'c')!;
    expect(circleHitsWall(c.x, c.y, RULES.playerRadius)).toBe(false);
  });

  it('ignores preferSpawn when debug roles are off', () => {
    const bus = new Bus();
    const room = new Room('nodebug', bus, {});
    rooms.push(room);
    const out: ServerMessage[] = [];
    bus.subscribe<RoomOutput>('room.nodebug.out', (o) => out.push(o.msg));
    const send = (clientId: string, msg: RoomInput['msg']) =>
      bus.publish<RoomInput>('room.nodebug.in', { clientId, msg });
    const pin = adjacentFloorPair()[0];
    send('a', { type: 'join', name: 'A', preferRole: 'seeker' });
    send('b', { type: 'join', name: 'B', preferRole: 'hider', preferSpawn: pin });
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    const snap = [...out].reverse().find((m): m is Snapshot => m.type === 'snapshot')!;
    const b = snap.players.find((p) => p.id === 'b')!;
    expect(Math.hypot(b.x - pin.x, b.y - pin.y)).toBeGreaterThan(1);
  });
});

describe('host & kick', () => {
  it('makes the first joiner host and transfers the seat when the host leaves', () => {
    const { send, lastSnapshot } = setup();
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.hostId).toBe('a');
    send('a', { type: 'disconnect' });
    vi.advanceTimersByTime(RULES.reconnectGraceMs + 100);
    const snap = lastSnapshot()!;
    expect(snap.players.find((p) => p.id === 'a')).toBeUndefined();
    expect(snap.hostId).toBe('b');
  });

  it('keeps the host seat across a reconnect resume', () => {
    const { send, lastSnapshot, welcomeFor } = setup();
    send('a', { type: 'disconnect' });
    vi.advanceTimersByTime(100);
    send('a2', { type: 'join', name: 'A', resumeId: 'a', resumeToken: welcomeFor('a')!.resumeToken });
    vi.advanceTimersByTime(100);
    const snap = lastSnapshot()!;
    expect(snap.hostId).toBe('a');
    expect(snap.players.find((p) => p.id === 'a')!.connected).toBe(true);
  });

  it('host kick frees the seat, closes the socket and allows rejoining', () => {
    const { send, lastSnapshot, outputs } = setup();
    send('c', { type: 'join', name: 'C', preferRole: 'hider' });
    send('a', { type: 'kick', targetId: 'c' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'c')).toBeUndefined();
    expect(lastSnapshot()!.hostId).toBe('a');
    const kickOut = outputs.find((o) => o.to === 'c' && o.msg.type === 'removed');
    expect(kickOut?.close).toBe(true);
    expect(kickOut?.msg).toMatchObject({ type: 'removed' });
    expect(
      outputs.some(
        (o) =>
          o.msg.type === 'event' &&
          o.msg.event.type === 'player_kicked' &&
          o.msg.event.playerId === 'c',
      ),
    ).toBe(true);
    // Not a permanent ban: a fresh join (the client's rejoin button) seats the
    // kicked player again as a member.
    send('c2', { type: 'join', name: 'C' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'c2')).toBeDefined();
    expect(lastSnapshot()!.hostId).toBe('a');
  });

  it('lets a member leave voluntarily and frees the seat', () => {
    const { send, lastSnapshot, outputs } = setup();
    send('b', { type: 'leave' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'b')).toBeUndefined();
    expect(lastSnapshot()!.hostId).toBe('a');
    const out = outputs.find((o) => o.to === 'b' && o.msg.type === 'removed');
    expect(out?.close).toBe(true);
    expect(
      outputs.some(
        (o) =>
          o.msg.type === 'event' &&
          o.msg.event.type === 'player_left' &&
          o.msg.event.playerId === 'b',
      ),
    ).toBe(true);
  });

  it('transfers the host seat when the host leaves voluntarily', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'leave' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'a')).toBeUndefined();
    expect(lastSnapshot()!.hostId).toBe('b');
  });

  it('ignores kicks from non-hosts and from the host targeting itself', () => {
    const { send, lastSnapshot } = setup();
    send('b', { type: 'kick', targetId: 'a' });
    send('a', { type: 'kick', targetId: 'a' });
    send('a', { type: 'kick', targetId: 'ghost' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players).toHaveLength(2);
    expect(lastSnapshot()!.hostId).toBe('a');
  });

  it('kicking the last hider mid-round settles the round for the seeker', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    send('a', { type: 'kick', targetId: 'b' });
    vi.advanceTimersByTime(100);
    const snap = lastSnapshot()!;
    expect(snap.round.phase).toBe('ended');
    expect(snap.round.result).toBe('seeker_win');
  });

  it('does not flag broadcast start rejections fatal (reconnect stays alive)', () => {
    const { send, outputs } = setup([['a', 'A', 'seeker']]);
    send('a', { type: 'start' });
    const err = outputs.find((o) => o.msg.type === 'error');
    expect(err?.msg).toMatchObject({ type: 'error', message: '至少需要 2 名玩家才能开局' });
    expect(err?.msg.type === 'error' ? err.msg.fatal : undefined).toBeUndefined();
  });

  it('rejects start from non-hosts; the host can still open the round', () => {
    const { send, lastSnapshot, outputs } = setup();
    send('b', { type: 'start' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.round.phase).toBe('lobby');
    const err = outputs.find((o) => o.to === 'b' && o.msg.type === 'error');
    expect(err?.msg).toMatchObject({ type: 'error', message: '只有房主可以开始游戏' });
    expect(err?.msg.type === 'error' ? err.msg.fatal : undefined).toBeUndefined();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.round.phase).toBe('playing');
  });

  it('rejects a member 再来一局 after the round ends; the new host can start', () => {
    const { send, lastSnapshot, outputs } = setup();
    send('c', { type: 'join', name: 'C', preferRole: 'hider' });
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    vi.setSystemTime(lastSnapshot()!.round.endsAt + 1);
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.round.phase).toBe('ended');
    // A member's restart is rejected just like a lobby start.
    send('b', { type: 'start' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.round.phase).toBe('ended');
    expect(
      outputs.some((o) => o.to === 'b' && o.msg.type === 'error'),
    ).toBe(true);
    // Host leaves after the round: the seat transfers, and only the new host
    // may open the next round.
    send('a', { type: 'leave' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.hostId).toBe('b');
    send('b', { type: 'start' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.round.phase).toBe('playing');
  });
});

// --- hider skill arbitration -------------------------------------------------

/** Two adjacent walkable tile centers (map-agnostic fixture, 20px apart). */
function adjacentFloorPair() {
  for (let r = 1; r < ROWS - 1; r++) {
    for (let c = 1; c < COLS - 2; c++) {
      if (!isWallTile(c, r) && !isWallTile(c + 1, r)) {
        return [
          { x: (c + 0.5) * TILE, y: (r + 0.5) * TILE },
          { x: (c + 1.5) * TILE, y: (r + 0.5) * TILE },
        ];
      }
    }
  }
  throw new Error('no adjacent-floor fixture');
}

/** A floor tile with 8+ open tiles to its right: a full-range blink fits. */
function openFloorRun() {
  for (let r = 1; r < ROWS - 1; r++) {
    for (let c = 1; c < COLS - 9; c++) {
      let open = true;
      for (let k = 0; k <= 8; k++) if (isWallTile(c + k, r)) open = false;
      if (open) return { x: (c + 0.5) * TILE, y: (r + 0.5) * TILE };
    }
  }
  throw new Error('no open-floor-run fixture');
}

/** Start a round and jump past the countdown; returns the unlocked snapshot. */
function startedRound(send: (id: string, msg: RoomInput['msg']) => void, lastSnapshot: () => Snapshot | undefined) {
  send('a', { type: 'start' });
  vi.advanceTimersByTime(100);
  vi.setSystemTime(lastSnapshot()!.round.startsAt + 1);
  return lastSnapshot()!;
}

function skillEvents(outputs: RoomOutput[]): GameEvent[] {
  return outputs
    .filter((o) => o.msg.type === 'event' && o.msg.event.type === 'skill')
    .map((o) => (o.msg.type === 'event' ? o.msg.event : null)!)
    .filter((e): e is GameEvent => !!e && e.type === 'skill');
}

describe('hider combat skill draw', () => {
  it('assigns every hider a random combat skill and the seeker a random seeker attack skill', () => {
    const { send, lastSnapshot } = setup();
    send('c', { type: 'join', name: 'C', preferRole: 'hider' });
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    const snap = lastSnapshot()!;
    const valid = ['blind', 'haste', 'slow', 'blink', 'bond'];
    for (const p of snap.players.filter((p) => p.role === 'hider')) {
      expect(valid).toContain(p.attackSkill);
    }
    expect(['nightfall', 'dominion']).toContain(
      snap.players.find((p) => p.role === 'seeker')!.attackSkill,
    );
  });

  it('never deals the same combat skill twice in one round (full room)', () => {
    const { send, lastSnapshot } = setup();
    for (const id of ['c', 'd', 'e', 'f']) {
      send(id, { type: 'join', name: id.toUpperCase(), preferRole: 'hider' });
    }
    for (let round = 0; round < 10; round++) {
      send('a', { type: 'start' });
      vi.advanceTimersByTime(100);
      const skills = lastSnapshot()!
        .players.filter((p) => p.role === 'hider')
        .map((p) => p.attackSkill);
      expect(skills).toHaveLength(5);
      expect(new Set(skills).size).toBe(5);
      vi.setSystemTime(lastSnapshot()!.round.endsAt + 1);
      vi.advanceTimersByTime(100);
    }
  });

  it('honors preferCombat in debug mode and resets it on toLobby', () => {
    const { send, lastSnapshot } = setup();
    send('b', { type: 'leave' });
    vi.advanceTimersByTime(100);
    send('b2', { type: 'join', name: 'B', preferRole: 'hider', preferCombat: 'blind' });
    vi.advanceTimersByTime(100);
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'b2')!.attackSkill).toBe('blind');
    vi.setSystemTime(lastSnapshot()!.round.endsAt + 1);
    vi.advanceTimersByTime(100);
    send('a', { type: 'toLobby' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'b2')!.attackSkill).toBeNull();
  });

  it('keeps no-trail on the escape slot independent of the combat cooldown', () => {
    const { send, lastSnapshot } = setup();
    startedRound(send, lastSnapshot);
    send('b', { type: 'debug_skill', skill: 'blind' });
    send('b', { type: 'skill', slot: 'attack' });
    send('b', { type: 'skill', slot: 'escape' }); // no-trail still fires
    vi.advanceTimersByTime(100);
    const hider = lastSnapshot()!.players.find((p) => p.id === 'b')!;
    expect(hider.skillUntil - Date.now()).toBe(RULES.hiderSkillDurationMs - 100);
    expect(hider.attackReadyAt - Date.now()).toBe(RULES.hiderCombatCooldownMs - 100);
  });
});

describe('seeker attack skill arbitration', () => {
  it('honors a seeker preferCombat in debug mode; a hider cannot take a seeker skill', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'leave' });
    send('b', { type: 'leave' });
    vi.advanceTimersByTime(100);
    send('a2', { type: 'join', name: 'A', preferRole: 'seeker', preferCombat: 'nightfall' });
    send('b2', { type: 'join', name: 'B', preferRole: 'hider' });
    vi.advanceTimersByTime(100);
    send('a2', { type: 'start' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'a2')!.attackSkill).toBe('nightfall');
    // debug_skill is role-scoped: a hider asking for a seeker skill is ignored.
    send('b2', { type: 'debug_skill', skill: 'nightfall' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'b2')!.attackSkill).not.toBe('nightfall');
  });

  it('nightfall opens a 5s window with a 45s cooldown and broadcasts the event', () => {
    const { send, lastSnapshot, outputs } = setup();
    startedRound(send, lastSnapshot);
    send('a', { type: 'debug_skill', skill: 'nightfall' });
    send('a', { type: 'skill', slot: 'attack' });
    vi.advanceTimersByTime(100);
    const seeker = lastSnapshot()!.players.find((p) => p.id === 'a')!;
    expect(seeker.attackUntil - Date.now()).toBe(RULES.nightfallDurationMs - 100);
    expect(seeker.attackReadyAt - Date.now()).toBe(RULES.seekerAttackCooldownMs - 100);
    const ev = skillEvents(outputs).find((e) => e.type === 'skill' && e.kind === 'nightfall');
    expect(ev && ev.type === 'skill' ? ev.playerId : undefined).toBe('a');
    // Cooldown blocks a second cast.
    send('a', { type: 'skill', slot: 'attack' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'a')!.attackUntil).toBe(seeker.attackUntil);
  });

  it('dominion opens a 2s freeze window; the escape slot stays independent', () => {
    const { send, lastSnapshot } = setup();
    startedRound(send, lastSnapshot);
    send('a', { type: 'debug_skill', skill: 'dominion' });
    send('a', { type: 'skill', slot: 'attack' });
    send('a', { type: 'skill', slot: 'escape' }); // eagle-eye still fires
    vi.advanceTimersByTime(100);
    const seeker = lastSnapshot()!.players.find((p) => p.id === 'a')!;
    expect(seeker.attackUntil - Date.now()).toBe(RULES.dominionDurationMs - 100);
    expect(seeker.skillUntil - Date.now()).toBe(RULES.seekerSkillDurationMs - 100);
  });

  it('rejects seeker attack casts during the start countdown', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    send('a', { type: 'debug_skill', skill: 'nightfall' });
    send('a', { type: 'skill', slot: 'attack' });
    vi.advanceTimersByTime(100);
    const seeker = lastSnapshot()!.players.find((p) => p.id === 'a')!;
    expect(seeker.attackUntil).toBe(0);
    expect(seeker.attackReadyAt).toBe(0);
  });
});

describe('blind / slow targeting', () => {
  it('blind hits the seeker in range with LOS and consumes the 45s cooldown', () => {
    const { send, lastSnapshot, outputs } = setup();
    startedRound(send, lastSnapshot);
    const [p1, p2] = adjacentFloorPair();
    send('a', { type: 'move', x: p1.x, y: p1.y, dir: 0 });
    send('b', { type: 'move', x: p2.x, y: p2.y, dir: 0 });
    send('b', { type: 'debug_skill', skill: 'blind' });
    send('b', { type: 'skill', slot: 'attack' });
    vi.advanceTimersByTime(100);
    const snap = lastSnapshot()!;
    const seeker = snap.players.find((p) => p.id === 'a')!;
    const hider = snap.players.find((p) => p.id === 'b')!;
    expect(seeker.blindUntil - Date.now()).toBe(RULES.hiderCombatDurationMs - 100);
    expect(hider.attackUntil).toBe(0); // debuff lives on the seeker, not the caster
    expect(hider.attackReadyAt - Date.now()).toBe(RULES.hiderCombatCooldownMs - 100);
    const ev = skillEvents(outputs).find((e) => e.type === 'skill' && e.kind === 'blind');
    expect(ev && ev.type === 'skill' ? ev.hit : undefined).toBe(true);
  });

  it('blind whiffs out of range: no debuff, but the cooldown is still consumed', () => {
    const { send, lastSnapshot, outputs } = setup();
    startedRound(send, lastSnapshot);
    // Spawns are > 300px apart (10× capture range), far beyond the 150px blind range.
    send('b', { type: 'debug_skill', skill: 'blind' });
    send('b', { type: 'skill', slot: 'attack' });
    vi.advanceTimersByTime(100);
    const snap = lastSnapshot()!;
    expect(snap.players.find((p) => p.id === 'a')!.blindUntil).toBe(0);
    expect(snap.players.find((p) => p.id === 'b')!.attackReadyAt - Date.now()).toBe(
      RULES.hiderCombatCooldownMs - 100,
    );
    const ev = skillEvents(outputs).find((e) => e.type === 'skill' && e.kind === 'blind');
    expect(ev && ev.type === 'skill' ? ev.hit : undefined).toBe(false);
  });

  it('slow hits set the seeker slow window', () => {
    const { send, lastSnapshot } = setup();
    startedRound(send, lastSnapshot);
    const [p1, p2] = adjacentFloorPair();
    send('a', { type: 'move', x: p1.x, y: p1.y, dir: 0 });
    send('b', { type: 'move', x: p2.x, y: p2.y, dir: 0 });
    send('b', { type: 'debug_skill', skill: 'slow' });
    send('b', { type: 'skill', slot: 'attack' });
    vi.advanceTimersByTime(100);
    const seeker = lastSnapshot()!.players.find((p) => p.id === 'a')!;
    expect(seeker.slowUntil - Date.now()).toBe(RULES.hiderCombatDurationMs - 100);
    expect(seeker.blindUntil).toBe(0);
  });

  it('haste opens a 3s attack-slot window on the caster with a 45s cooldown', () => {
    const { send, lastSnapshot } = setup();
    startedRound(send, lastSnapshot);
    send('b', { type: 'debug_skill', skill: 'haste' });
    send('b', { type: 'skill', slot: 'attack' });
    vi.advanceTimersByTime(100);
    const hider = lastSnapshot()!.players.find((p) => p.id === 'b')!;
    expect(hider.attackUntil - Date.now()).toBe(RULES.hiderCombatDurationMs - 100);
    expect(hider.attackReadyAt - Date.now()).toBe(RULES.hiderCombatCooldownMs - 100);
    expect(hider.skillUntil).toBe(0); // escape slot untouched
  });
});

describe('teleport skills', () => {
  it('blink moves the caster to the authoritative landing and broadcasts it', () => {
    const { send, lastSnapshot, outputs } = setup();
    startedRound(send, lastSnapshot);
    const p1 = openFloorRun();
    send('b', { type: 'move', x: p1.x, y: p1.y, dir: 0 });
    send('b', { type: 'debug_skill', skill: 'blink' });
    send('b', { type: 'skill', slot: 'attack' });
    vi.advanceTimersByTime(100);
    const hider = lastSnapshot()!.players.find((p) => p.id === 'b')!;
    const ev = skillEvents(outputs).find((e) => e.type === 'skill' && e.kind === 'blink');
    const tp = ev && ev.type === 'skill' ? ev.teleport : undefined;
    expect(tp).toBeDefined();
    expect(hider.x).toBe(tp!.x);
    expect(hider.y).toBe(tp!.y);
    // Open floor: the full 5x-capture distance applies.
    expect(hider.x - p1.x).toBeCloseTo(RULES.captureDistance * RULES.hiderSkillRangeMult, 1);
    expect(hider.y).toBeCloseTo(p1.y, 1);
    expect(circleHitsWall(hider.x, hider.y, RULES.playerRadius)).toBe(false);
  });

  it('bond refuses to fire without a teammate in range (no cooldown burned)', () => {
    const { send, lastSnapshot } = setup();
    startedRound(send, lastSnapshot);
    // b stays at its spawn; this 2-player room has no teammate at all, so
    // bond cannot fire (hider↔hider spawns are also > 300px apart when present).
    send('b', { type: 'debug_skill', skill: 'bond' });
    send('b', { type: 'skill', slot: 'attack' });
    vi.advanceTimersByTime(100);
    const hider = lastSnapshot()!.players.find((p) => p.id === 'b')!;
    expect(hider.attackReadyAt).toBe(0);
  });

  it('bond teleports beside the farthest teammate inside the range', () => {
    const { send, lastSnapshot } = setup();
    send('c', { type: 'join', name: 'C', preferRole: 'hider' });
    send('d', { type: 'join', name: 'D', preferRole: 'hider' });
    startedRound(send, lastSnapshot);
    const [p1, p2] = adjacentFloorPair();
    // c close to b (20px), d a bit farther but still inside the 210px range.
    send('b', { type: 'move', x: p1.x, y: p1.y, dir: 0 });
    send('c', { type: 'move', x: p2.x, y: p2.y, dir: 0 });
    send('d', { type: 'move', x: p1.x + 100, y: p1.y, dir: 0 });
    vi.advanceTimersByTime(100);
    const before = lastSnapshot()!.players.find((p) => p.id === 'd')!;
    // d's spot must be walkable for the fixture to be meaningful; snap it if not.
    send('b', { type: 'debug_skill', skill: 'bond' });
    send('b', { type: 'skill', slot: 'attack' });
    vi.advanceTimersByTime(100);
    const snap = lastSnapshot()!;
    const b = snap.players.find((p) => p.id === 'b')!;
    const d = snap.players.find((p) => p.id === 'd')!;
    // Farthest in-range teammate wins: d (100px) over c (20px), when d is in range.
    const dInRange = Math.hypot(before.x - p1.x, before.y - p1.y) <= RULES.captureDistance * RULES.bondRangeMult;
    const target = dInRange ? d : snap.players.find((p) => p.id === 'c')!;
    expect(Math.hypot(b.x - target.x, b.y - target.y)).toBeLessThanOrEqual(RULES.playerRadius * 2 + 3);
    expect(b.attackReadyAt - Date.now()).toBe(RULES.hiderCombatCooldownMs - 100);
  });
});

// --- resume authentication ----------------------------------------------------

describe('resume authentication', () => {
  it('issues a resumeToken in welcome (fresh and resume) and never in snapshots', () => {
    const { send, lastSnapshot, outputs, welcomeFor } = setup();
    const fresh = welcomeFor('b')!;
    expect(typeof fresh.resumeToken).toBe('string');
    expect(fresh.resumeToken.length).toBeGreaterThan(0);
    vi.advanceTimersByTime(100);
    expect(JSON.stringify(lastSnapshot())).not.toContain(fresh.resumeToken);

    send('b', { type: 'disconnect' });
    vi.advanceTimersByTime(100);
    send('b2', { type: 'join', name: 'B', resumeId: 'b', resumeToken: fresh.resumeToken });
    vi.advanceTimersByTime(100);
    const resumed = welcomeFor('b2')!;
    expect(resumed.playerId).toBe('b');
    expect(resumed.resumeToken).toBe(fresh.resumeToken); // stable for the seat's lifetime
    expect(JSON.stringify(lastSnapshot())).not.toContain(fresh.resumeToken);
    // Welcomes are addressed only to the owning socket.
    const welcomes = outputs.filter((o) => o.msg.type === 'welcome');
    expect(welcomes.length).toBeGreaterThan(0);
    expect(welcomes.every((o) => o.to === 'a' || o.to === 'b' || o.to === 'b2')).toBe(true);
  });

  it('rejects a wrong token with fatal bad-token and keeps the seat untaken', () => {
    const { send, lastSnapshot, outputs, welcomeFor } = setup();
    const token = welcomeFor('b')!.resumeToken;
    send('b', { type: 'disconnect' });
    vi.advanceTimersByTime(100);
    send('attacker', { type: 'join', name: 'X', resumeId: 'b', resumeToken: 'wrong' });
    vi.advanceTimersByTime(100);
    const err = outputs.find((o) => o.to === 'attacker' && o.msg.type === 'error');
    expect(err?.msg).toMatchObject({
      type: 'error',
      fatal: true,
      code: 'bad-token',
      message: '重连凭证无效，请重新加入',
    });
    const snap = lastSnapshot()!;
    expect(snap.players.find((p) => p.id === 'b')!.connected).toBe(false);
    expect(snap.players.find((p) => p.id === 'attacker')).toBeUndefined();
    // The real owner can still resume afterwards.
    send('b2', { type: 'join', name: 'B', resumeId: 'b', resumeToken: token });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'b')!.connected).toBe(true);
  });

  it('rejects a missing token with fatal bad-token', () => {
    const { send, lastSnapshot, outputs } = setup();
    send('b', { type: 'disconnect' });
    vi.advanceTimersByTime(100);
    send('attacker', { type: 'join', name: 'X', resumeId: 'b' });
    vi.advanceTimersByTime(100);
    const err = outputs.find((o) => o.to === 'attacker' && o.msg.type === 'error');
    expect(err?.msg).toMatchObject({ type: 'error', fatal: true, code: 'bad-token' });
    expect(lastSnapshot()!.players.find((p) => p.id === 'b')!.connected).toBe(false);
    expect(lastSnapshot()!.players.find((p) => p.id === 'attacker')).toBeUndefined();
  });

  it('rejects resume of a still-online seat with fatal seat-live', () => {
    const { send, outputs, welcomeFor } = setup();
    const token = welcomeFor('b')!.resumeToken;
    send('dup', { type: 'join', name: 'B', resumeId: 'b', resumeToken: token });
    vi.advanceTimersByTime(100);
    const err = outputs.find((o) => o.to === 'dup' && o.msg.type === 'error');
    expect(err?.msg).toMatchObject({
      type: 'error',
      fatal: true,
      code: 'seat-live',
      message: '该玩家仍在线，无法重复重连',
    });
  });

  it('rejects an unknown resumeId with fatal seat-expired instead of a fresh join', () => {
    const { send, lastSnapshot, outputs } = setup();
    send('ghost', { type: 'join', name: 'X', resumeId: 'no-such-seat', resumeToken: 't' });
    vi.advanceTimersByTime(100);
    const err = outputs.find((o) => o.to === 'ghost' && o.msg.type === 'error');
    expect(err?.msg).toMatchObject({
      type: 'error',
      fatal: true,
      code: 'seat-expired',
      message: '席位已过期，请重新加入',
    });
    expect(lastSnapshot()!.players).toHaveLength(2); // no new seat created
    expect(lastSnapshot()!.players.find((p) => p.id === 'ghost')).toBeUndefined();
  });

  it('invalidates the token once the seat is removed (grace expired)', () => {
    const { send, lastSnapshot, outputs, welcomeFor } = setup();
    const token = welcomeFor('b')!.resumeToken;
    send('b', { type: 'disconnect' });
    vi.advanceTimersByTime(RULES.reconnectGraceMs + 100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'b')).toBeUndefined();
    send('b2', { type: 'join', name: 'B', resumeId: 'b', resumeToken: token });
    vi.advanceTimersByTime(100);
    const err = outputs.find((o) => o.to === 'b2' && o.msg.type === 'error');
    expect(err?.msg).toMatchObject({ type: 'error', fatal: true, code: 'seat-expired' });
    expect(lastSnapshot()!.players.find((p) => p.id === 'b2')).toBeUndefined();
  });
});

describe('handler defense in depth', () => {
  it('swallows an unexpected handler error instead of crashing the process', () => {
    const { send, lastSnapshot } = setup();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // Bypass the gateway validator: a numeric name throws inside join.
    send('boom', { type: 'join', name: 123 } as unknown as RoomInput['msg']);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
    // The room keeps working afterwards.
    send('c', { type: 'join', name: 'C', preferRole: 'hider' });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'c')).toBeDefined();
  });
});
