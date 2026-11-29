import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import { Bus } from './bus';
import { Room, type RoomInput, type RoomOutput } from './room';
import { renderMapPng } from './mapPng';

const PORT = Number(process.env.PORT ?? 8080);
const DEBUG_ROLES = process.env.DEBUG_ROLES === '1';

const bus = new Bus();
const rooms = new Map<string, Room>();
const roomSockets = new Map<string, Map<string, WebSocket>>();
const roomUnsubs = new Map<string, () => void>();

function getRoom(code: string): Room {
  let room = rooms.get(code);
  if (!room) {
    room = new Room(code, bus, { debugRoles: DEBUG_ROLES });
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
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws, req) => {
  const params = new URL(req.url ?? '', 'http://localhost').searchParams;
  const rawRoom = params.get('room') ?? '1';
  const code = /^[A-Za-z0-9_-]{1,16}$/.test(rawRoom) ? rawRoom : '1';
  const clientId = randomUUID();
  getRoom(code);
  roomSockets.get(code)!.set(clientId, ws);

  ws.on('message', (data) => {
    let msg: unknown;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    if (typeof msg !== 'object' || msg === null || !('type' in msg)) return;
    bus.publish<RoomInput>(`room.${code}.in`, {
      clientId,
      msg: msg as RoomInput['msg'],
    });
  });

  ws.on('close', () => {
    roomSockets.get(code)?.delete(clientId);
    bus.publish<RoomInput>(`room.${code}.in`, { clientId, msg: { type: 'disconnect' } });
    dropRoomIfEmpty(code);
  });
});

server.listen(PORT, () => {
  console.log(`[hideseek] server on http://localhost:${PORT} (ws /ws, debug map /debug/map.png)`);
  if (DEBUG_ROLES) console.log('[hideseek] DEBUG_ROLES=1: join.preferRole is honored');
});
