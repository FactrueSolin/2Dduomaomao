import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RULES, SPAWNS, type ServerMessage, type Snapshot } from '@hideseek/shared';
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
  for (const [id, name, preferRole] of seed) {
    send(id, { type: 'join', name, preferRole });
  }
  return { send, lastSnapshot, outputs };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  for (const r of rooms.splice(0)) r.dispose();
  vi.useRealTimers();
});

describe('round start countdown', () => {
  it('locks movement for 3s and offsets the round timer accordingly', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    const snap = lastSnapshot()!;
    expect(snap.round.phase).toBe('playing');
    expect(snap.round.startsAt - Date.now()).toBe(RULES.startCountdownMs - 100);
    expect(snap.round.endsAt - snap.round.startsAt).toBe(RULES.roundDurationMs);

    // Movement reports during the countdown are rejected server-side.
    const spawn = SPAWNS.hiders[0];
    send('b', { type: 'move', x: spawn.x + 80, y: spawn.y, dir: 0 });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'b')!.x).toBe(spawn.x);

    // After the countdown the same report is accepted.
    vi.setSystemTime(snap.round.startsAt + 1);
    send('b', { type: 'move', x: spawn.x + 80, y: spawn.y, dir: 0 });
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'b')!.x).toBe(spawn.x + 80);
  });

  it('grants the seeker the vision skill with a cooldown', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    vi.setSystemTime(lastSnapshot()!.round.startsAt + 1);
    send('a', { type: 'skill' });
    vi.advanceTimersByTime(100);
    const me = lastSnapshot()!.players.find((p) => p.id === 'a')!;
    expect(me.skillUntil - Date.now()).toBe(RULES.seekerSkillDurationMs - 100);
    send('a', { type: 'skill' }); // on cooldown: ignored
    vi.advanceTimersByTime(100);
    expect(lastSnapshot()!.players.find((p) => p.id === 'a')!.skillUntil).toBe(me.skillUntil);
  });

  it('gives each role its own skill duration and cooldown', () => {
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    vi.setSystemTime(lastSnapshot()!.round.startsAt + 1);
    send('b', { type: 'skill' }); // hider: 5s window / 20s cooldown
    send('a', { type: 'skill' }); // seeker: 3s window / 45s cooldown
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
    const spawn = SPAWNS.hiders[0];
    send('a', { type: 'move', x: spawn.x + 20, y: spawn.y, dir: 0 });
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
    const { send, lastSnapshot } = setup();
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    vi.setSystemTime(lastSnapshot()!.round.startsAt + 1);
    const spawn = SPAWNS.hiders[0];
    send('b', { type: 'move', x: spawn.x + 40, y: spawn.y, dir: 0 });
    vi.advanceTimersByTime(100);
    const pos = lastSnapshot()!.players.find((p) => p.id === 'b')!;

    send('b', { type: 'disconnect' });
    vi.advanceTimersByTime(100);
    const dropped = lastSnapshot()!.players.find((p) => p.id === 'b')!;
    expect(dropped.connected).toBe(false);
    expect(dropped.x).toBe(pos.x);

    // New socket id, same player id: role/position survive the resume.
    send('b2', { type: 'join', name: 'B', resumeId: 'b' });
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

describe('spawn distance invariant', () => {
  it('seats every hider at least minSpawnDistancePx from the seeker', () => {
    const { send, lastSnapshot } = setup();
    for (const id of ['c', 'd', 'e', 'f']) {
      send(id, { type: 'join', name: id.toUpperCase(), preferRole: 'hider' });
    }
    send('a', { type: 'start' });
    vi.advanceTimersByTime(100);
    const snap = lastSnapshot()!;
    const seeker = snap.players.find((p) => p.role === 'seeker')!;
    const hiders = snap.players.filter((p) => p.role === 'hider');
    expect(hiders).toHaveLength(5);
    for (const h of hiders) {
      expect(Math.hypot(h.x - seeker.x, h.y - seeker.y)).toBeGreaterThanOrEqual(
        RULES.minSpawnDistancePx,
      );
    }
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
    const { send, lastSnapshot } = setup();
    send('a', { type: 'disconnect' });
    vi.advanceTimersByTime(100);
    send('a2', { type: 'join', name: 'A', resumeId: 'a' });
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
