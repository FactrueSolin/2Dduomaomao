import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import { isValidRoomCode } from '@hideseek/shared';
import { Bus } from './bus';
import { Room, type RoomInput, type RoomOutput } from './room';
import { renderMapPng } from './mapPng';
import { validateClientMessage } from './validate';

/** Hard cap on concurrently live rooms (created lazily on first valid join). */
export const MAX_ROOMS = 100;
/** Heartbeat period: two missed rounds (~20s) terminate a silently dead socket. */
const HEARTBEAT_MS = 10_000;
const MAX_PAYLOAD_BYTES = 16 * 1024;

export interface Gateway {
  server: http.Server;
  wss: WebSocketServer;
  rooms: Map<string, Room>;
  /** Tear everything down (heartbeat, sockets, rooms, http). For tests/shutdown. */
  close(): Promise<void>;
}

/**
 * HTTP + WebSocket gateway. Owns connection lifecycle, room creation/eviction
 * and message validation; game logic lives in Room. Extracted from main.ts so
 * the connection rules can be exercised against a real server in tests.
 */
export function createGateway(opts: { debugRoles?: boolean } = {}): Gateway {
  const debugRoles = opts.debugRoles ?? false;
  const bus = new Bus();
  const rooms = new Map<string, Room>();
  const roomSockets = new Map<string, Map<string, WebSocket>>();
  const roomUnsubs = new Map<string, () => void>();

  function getRoom(code: string): Room {
    let room = rooms.get(code);
    if (!room) {
      room = new Room(code, bus, { debugRoles });
      rooms.set(code, room);
      roomSockets.set(code, new Map());
      const unsub = bus.subscribe<RoomOutput>(`room.${code}.out`, ({ to, msg, close }) => {
        const sockets = roomSockets.get(code);
        if (!sockets) return;
        const data = JSON.stringify(msg);
        for (const [clientId, ws] of sockets) {
          if (to && to !== clientId) continue;
          if (ws.readyState === ws.OPEN) {
            ws.send(data);
            if (close) ws.close();
          }
        }
      });
      const unsubEmpty = bus.subscribe(`room.${code}.empty`, () => dropRoomIfEmpty(code));
      roomUnsubs.set(code, () => {
        unsub();
        unsubEmpty();
      });
    }
    return room;
  }

  function dropRoomIfEmpty(code: string): void {
    const sockets = roomSockets.get(code);
    // Disconnected players still hold seats during the reconnect grace window.
    if (sockets && sockets.size === 0 && rooms.get(code)?.playerCount === 0) {
      rooms.get(code)?.dispose();
      rooms.delete(code);
      roomSockets.delete(code);
      roomUnsubs.get(code)?.();
      roomUnsubs.delete(code);
    }
  }

  let mapPngCache: Buffer | null = null;

  const server = http.createServer((req, res) => {
    const url = (req.url ?? '').split('?')[0];
    if (url === '/debug/map.png') {
      mapPngCache ??= renderMapPng();
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      res.end(mapPngCache);
      return;
    }
    if (url === '/health') {
      const body: { ok: boolean; rooms: number; nonce?: string } = { ok: true, rooms: rooms.size };
      // Screenshot scripts set HEALTH_NONCE to confirm the responder is the
      // process they spawned (not a stale server already bound to the port).
      if (process.env.HEALTH_NONCE) body.nonce = process.env.HEALTH_NONCE;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: MAX_PAYLOAD_BYTES });

  // Standard ws isAlive heartbeat: ping every round, terminate sockets that
  // missed two consecutive rounds. terminate() fires 'close', which runs the
  // normal disconnect -> reconnect-grace flow so the seat is freed on time.
  const alive = new WeakMap<WebSocket, boolean>();
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.readyState !== ws.OPEN) continue;
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, HEARTBEAT_MS);

  wss.on('connection', (ws, req) => {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
    // Protocol-level errors (e.g. a payload over maxPayload) already tear the
    // socket down; swallow them so they never surface as an uncaught exception.
    ws.on('error', () => {});

    const params = new URL(req.url ?? '', 'http://localhost').searchParams;
    const rawRoom = params.get('room');
    // Missing/empty room keeps the public room '1'; any other value must be a
    // valid code — invalid codes are rejected, never silently remapped.
    const code = rawRoom === null || rawRoom === '' ? '1' : rawRoom;
    if (!isValidRoomCode(code)) {
      ws.send(
        JSON.stringify({
          type: 'error',
          message: '房间号无效（仅字母/数字/_/-，1–16 位）',
          fatal: true,
          code: 'invalid-room',
        }),
      );
      ws.close();
      return;
    }

    const clientId = randomUUID();
    // Pending until the first valid join: no Room, no seat, no roomSockets
    // entry. Idle connections therefore cannot pile up rooms or seats.
    let joined = false;

    ws.on('message', (data) => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(String(data));
      } catch {
        return;
      }
      const msg = validateClientMessage(parsed);
      if (!msg) return; // malformed: silently dropped, never published
      if (!joined) {
        if (msg.type !== 'join') return; // pending: only a join can seat us
        if (!rooms.has(code) && rooms.size >= MAX_ROOMS) {
          ws.send(
            JSON.stringify({
              type: 'error',
              message: '服务器房间已满，请稍后再试',
              fatal: true,
              code: 'server-full',
            }),
          );
          ws.close();
          return;
        }
        getRoom(code);
        roomSockets.get(code)!.set(clientId, ws);
        joined = true;
      }
      bus.publish<RoomInput>(`room.${code}.in`, { clientId, msg });
    });

    ws.on('close', () => {
      if (!joined) return; // pending connection: nothing was ever seated
      roomSockets.get(code)?.delete(clientId);
      bus.publish<RoomInput>(`room.${code}.in`, { clientId, msg: { type: 'disconnect' } });
      dropRoomIfEmpty(code);
    });
  });

  function close(): Promise<void> {
    clearInterval(heartbeat);
    for (const ws of wss.clients) ws.terminate();
    for (const [code, room] of rooms) {
      room.dispose();
      roomUnsubs.get(code)?.();
    }
    rooms.clear();
    roomSockets.clear();
    roomUnsubs.clear();
    return new Promise((resolve) => {
      wss.close(() => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    });
  }

  return { server, wss, rooms, close };
}
