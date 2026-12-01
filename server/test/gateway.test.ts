import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import type { ServerMessage } from '@hideseek/shared';
import { createGateway, MAX_ROOMS, type Gateway } from '../src/gateway';

// Real-server tests: each case boots a gateway on an ephemeral port and talks
// to it over actual WebSockets / HTTP, so the connection rules are exercised
// exactly as a browser would.

let gw: Gateway | null = null;
let port = 0;

async function start(debugRoles = false): Promise<void> {
  gw = createGateway({ debugRoles });
  await new Promise<void>((resolve) => gw!.server.listen(0, '127.0.0.1', resolve));
  const addr = gw!.server.address();
  port = typeof addr === 'object' && addr !== null ? addr.port : 0;
}

afterEach(async () => {
  delete process.env.HEALTH_NONCE;
  await gw?.close();
  gw = null;
});

// Buffer incoming messages per connection so a reply that arrives before we
// start waiting for it (e.g. an immediate error+close) is never lost.
interface Conn {
  buf: ServerMessage[];
  waiters: { pred: (m: ServerMessage) => boolean; resolve: (m: ServerMessage) => void }[];
  closeCode: number | null;
}
const conns = new WeakMap<WebSocket, Conn>();

function connect(room?: string): Promise<WebSocket> {
  const qs = room === undefined ? '' : `?room=${encodeURIComponent(room)}`;
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${qs}`);
  const conn: Conn = { buf: [], waiters: [], closeCode: null };
  conns.set(ws, conn);
  ws.once('close', (code: number) => {
    conn.closeCode = code;
  });
  ws.on('message', (data) => {
    const m = JSON.parse(String(data)) as ServerMessage;
    const wi = conn.waiters.findIndex((w) => w.pred(m));
    if (wi >= 0) {
      const [w] = conn.waiters.splice(wi, 1);
      w.resolve(m);
    } else {
      conn.buf.push(m);
    }
  });
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function send(ws: WebSocket, msg: unknown): void {
  ws.send(JSON.stringify(msg));
}

function nextMessage(
  ws: WebSocket,
  pred: (m: ServerMessage) => boolean = () => true,
  timeoutMs = 3000,
): Promise<ServerMessage> {
  const conn = conns.get(ws)!;
  const bi = conn.buf.findIndex(pred);
  if (bi >= 0) return Promise.resolve(conn.buf.splice(bi, 1)[0]);
  return new Promise((resolve, reject) => {
    const waiter = {
      pred,
      resolve: (m: ServerMessage) => {
        clearTimeout(timer);
        resolve(m);
      },
    };
    const timer = setTimeout(() => {
      const i = conn.waiters.indexOf(waiter);
      if (i >= 0) conn.waiters.splice(i, 1);
      reject(new Error('timed out waiting for message'));
    }, timeoutMs);
    conn.waiters.push(waiter);
  });
}

function closed(ws: WebSocket, timeoutMs = 3000): Promise<number> {
  const conn = conns.get(ws)!;
  if (conn.closeCode !== null) return Promise.resolve(conn.closeCode);
  if (ws.readyState === WebSocket.CLOSED) return Promise.resolve(1006);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for close')), timeoutMs);
    ws.once('close', (code: number) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function health(): Promise<{ ok: boolean; rooms: number; nonce?: string }> {
  const res = await fetch(`http://127.0.0.1:${port}/health`);
  return (await res.json()) as { ok: boolean; rooms: number; nonce?: string };
}

type Welcome = Extract<ServerMessage, { type: 'welcome' }>;

async function joinRoom(ws: WebSocket, name = 'N'): Promise<Welcome> {
  const p = nextMessage(ws, (m) => m.type === 'welcome');
  send(ws, { type: 'join', name });
  return (await p) as Welcome;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('gateway: lazy room creation', () => {
  it('does not create a room until the first valid join', async () => {
    await start();
    const ws = await connect('lazy');
    expect((await health()).rooms).toBe(0);
    // Pending: non-join messages are ignored and malformed ones dropped, so
    // none of these may create a room or crash the process.
    send(ws, { type: 'move', x: 1, y: 1, dir: 0 });
    send(ws, { type: 'join', name: 123 });
    send(ws, { type: 'bogus' });
    ws.send('not json');
    await sleep(100);
    expect((await health()).rooms).toBe(0);
    const welcome = await joinRoom(ws);
    expect(welcome.room).toBe('lazy');
    expect((await health()).rooms).toBe(1);
    ws.close();
  });

  it('closing a pending connection creates no room', async () => {
    await start();
    const ws = await connect('pending');
    send(ws, { type: 'move', x: 0, y: 0, dir: 0 });
    ws.close();
    await closed(ws);
    await sleep(50);
    expect((await health()).rooms).toBe(0);
  });

  it('defaults missing/empty room to the public room 1', async () => {
    await start();
    const a = await connect();
    expect((await joinRoom(a)).room).toBe('1');
    const b = await connect('');
    expect((await joinRoom(b)).room).toBe('1');
    expect((await health()).rooms).toBe(1);
    a.close();
    b.close();
  });
});

describe('gateway: room code validation', () => {
  it('rejects an invalid room code with fatal invalid-room and creates no room', async () => {
    await start();
    const ws = await connect('bad room!');
    const msg = await nextMessage(ws);
    expect(msg).toMatchObject({ type: 'error', fatal: true, code: 'invalid-room' });
    await closed(ws);
    expect((await health()).rooms).toBe(0);
  });

  it('rejects an over-long room code', async () => {
    await start();
    const ws = await connect('a'.repeat(17));
    const msg = await nextMessage(ws);
    expect(msg).toMatchObject({ type: 'error', fatal: true, code: 'invalid-room' });
    await closed(ws);
    expect((await health()).rooms).toBe(0);
  });
});

describe('gateway: room cap', () => {
  it('refuses new rooms beyond MAX_ROOMS but keeps existing rooms joinable', async () => {
    await start();
    const clients: WebSocket[] = [];
    for (let i = 0; i < MAX_ROOMS; i++) {
      const ws = await connect(`r${i}`);
      await joinRoom(ws);
      clients.push(ws);
    }
    expect((await health()).rooms).toBe(MAX_ROOMS);

    const extra = await connect('overflow');
    const p = nextMessage(extra);
    send(extra, { type: 'join', name: 'N' });
    expect(await p).toMatchObject({ type: 'error', fatal: true, code: 'server-full' });
    await closed(extra);
    expect((await health()).rooms).toBe(MAX_ROOMS);

    // An existing room still accepts joins at the cap.
    const again = await connect('r0');
    expect((await joinRoom(again)).room).toBe('r0');
    again.close();
    for (const ws of clients) ws.close();
  }, 20000);
});

describe('gateway: malformed messages never crash the process', () => {
  it('drops malformed payloads and keeps serving valid ones', async () => {
    await start();
    const ws = await connect('safe');
    await joinRoom(ws);
    const bad = [
      '{"type":"join","name":123}',
      '{"type":"move","x":"NaN","y":0,"dir":0}',
      '{"type":"skill","slot":"nope"}',
      '{"type":"capture","targetId":5}',
      '{"type":"kick"}',
      '{"type":"debug_end","result":"draw"}',
      '{"type":"unknown"}',
      '[1,2,3]',
      'null',
      'not json at all',
    ];
    for (const b of bad) ws.send(b);
    // A second client can still join and the room still broadcasts snapshots.
    const ws2 = await connect('safe');
    const welcome = await joinRoom(ws2);
    expect(welcome.snapshot.players).toHaveLength(2);
    const snap = await nextMessage(ws2, (m) => m.type === 'snapshot');
    expect(snap.type).toBe('snapshot');
    expect((await health()).ok).toBe(true);
    ws.close();
    ws2.close();
  });
});

describe('gateway: maxPayload', () => {
  it('closes a connection that exceeds the 16KiB payload limit', async () => {
    await start();
    const ws = await connect('big');
    await joinRoom(ws);
    ws.send('x'.repeat(17 * 1024));
    expect(await closed(ws)).toBe(1009); // message too big
  });
});

describe('gateway: /health nonce', () => {
  it('echoes HEALTH_NONCE when set and omits it otherwise', async () => {
    await start();
    expect(await health()).toEqual({ ok: true, rooms: 0 });
    process.env.HEALTH_NONCE = 'nonce-abc-123';
    expect(await health()).toEqual({ ok: true, rooms: 0, nonce: 'nonce-abc-123' });
    delete process.env.HEALTH_NONCE;
    expect(await health()).toEqual({ ok: true, rooms: 0 });
  });
});

describe('gateway: resume over a real socket', () => {
  it('restores the same seat with the issued token', async () => {
    await start();
    const ws = await connect('resume');
    const welcome = await joinRoom(ws, 'R');
    const { playerId, resumeToken } = welcome;
    expect(typeof resumeToken).toBe('string');
    expect(resumeToken.length).toBeGreaterThan(0);
    ws.close();
    await closed(ws);
    await sleep(50);

    const ws2 = await connect('resume');
    const p = nextMessage(ws2, (m) => m.type === 'welcome');
    send(ws2, { type: 'join', name: 'R', resumeId: playerId, resumeToken });
    const resumed = (await p) as Welcome;
    expect(resumed.playerId).toBe(playerId);
    expect(resumed.resumeToken).toBe(resumeToken);
    ws2.close();
  });

  it('rejects a wrong token over the wire without taking the seat', async () => {
    await start();
    const ws = await connect('hijack');
    const welcome = await joinRoom(ws, 'R');
    ws.close();
    await closed(ws);
    await sleep(50);

    const attacker = await connect('hijack');
    const p = nextMessage(attacker, (m) => m.type === 'error');
    send(attacker, { type: 'join', name: 'X', resumeId: welcome.playerId, resumeToken: 'wrong' });
    expect(await p).toMatchObject({ type: 'error', fatal: true, code: 'bad-token' });
    attacker.close();

    // The real owner still resumes afterwards.
    const owner = await connect('hijack');
    const p2 = nextMessage(owner, (m) => m.type === 'welcome');
    send(owner, {
      type: 'join',
      name: 'R',
      resumeId: welcome.playerId,
      resumeToken: welcome.resumeToken,
    });
    expect(((await p2) as Welcome).playerId).toBe(welcome.playerId);
    owner.close();
  });
});
