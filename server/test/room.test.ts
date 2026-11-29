import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RULES, SPAWNS, type ServerMessage, type Snapshot } from '@hideseek/shared';
import { Bus } from '../src/bus';
import { Room, type RoomInput, type RoomOutput } from '../src/room';

const rooms: Room[] = [];

function setup() {
  const bus = new Bus();
  const room = new Room('test', bus, { debugRoles: true });
  rooms.push(room);
  const out: ServerMessage[] = [];
  bus.subscribe<RoomOutput>('room.test.out', ({ msg }) => out.push(msg));
  const send = (clientId: string, msg: RoomInput['msg']) =>
    bus.publish<RoomInput>('room.test.in', { clientId, msg });
  const lastSnapshot = (): Snapshot | undefined =>
    [...out].reverse().find((m): m is Snapshot => m.type === 'snapshot');
  send('a', { type: 'join', name: 'A', preferRole: 'seeker' });
  send('b', { type: 'join', name: 'B', preferRole: 'hider' });
  return { send, lastSnapshot };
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
