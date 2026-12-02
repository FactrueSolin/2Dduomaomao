import type {
  AttackSkill,
  ClientMessage,
  GameEvent,
  Point,
  Role,
  ServerMessage,
  Snapshot,
} from '@hideseek/shared';

/** Machine-readable fatal reason, derived from the protocol's error message. */
export type ErrorCode = NonNullable<Extract<ServerMessage, { type: 'error' }>['code']>;

/** Server port: defaults to 8080 (the default of server/src/main.ts PORT).
 * Build-time knob so the screenshot suite can run when another local app owns
 * 8080 — it starts vite with VITE_SERVER_PORT matching the server's PORT. */
const SERVER_PORT: string = import.meta.env.VITE_SERVER_PORT ?? '8080';

/**
 * WebSocket client. Receives the unfiltered full-room snapshot stream and
 * game events; keeps a smoothed server-clock offset so skill windows and the
 * round timer line up across clients.
 */
export class Net {
  playerId = '';
  /** Secret resume credential issued in welcome (stable for the seat's
   * lifetime). main.ts persists it per room so a page refresh can resume. */
  resumeToken = '';
  room = '';
  latest: Snapshot | null = null;
  /** False while the socket is down: movement freezes, overlay shows. */
  online = false;
  /** Bumped on every welcome so the game resyncs after a reconnect. */
  epoch = 0;
  onEvent: (event: GameEvent) => void = () => {};
  onStatus: (
    status: 'open' | 'closed' | 'error' | 'removed',
    message?: string,
    code?: ErrorCode,
  ) => void = () => {};

  private ws: WebSocket | null = null;
  private timeOffset = 0;
  private pendingRoom = '';
  private name = '';
  private preferRole?: Role;
  private preferCombat?: AttackSkill;
  private preferSpawn?: Point;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  /** True once a request can never succeed by retrying (server fatal error or
   * exhausted retries): auto-reconnect stops and the client returns to the
   * join screen. */
  fatal = false;
  /** True once the seat was removed (kicked / left): the client returns to the
   * join screen instead of retrying; rejoining is a fresh, allowed join. */
  private removed = false;
  /** Test-only: floor for the next retry delay, so the disconnected window is
   * wide enough to observe and screenshot before automatic reconnect fires. */
  private retryDelayOverrideMs: number | null = null;
  /** Timestamp of the last raw ws message, for the silent-death watchdog. */
  private lastMessageAt = 0;
  private watchdog: ReturnType<typeof setInterval> | null = null;

  connect(
    room: string,
    name: string,
    preferRole?: Role,
    preferCombat?: AttackSkill,
    resume?: { playerId: string; token: string },
    preferSpawn?: Point,
  ): void {
    // Tear down any previous socket first: its handlers must not fire into
    // this session (ghost seats / stale fatal flags), and a pending retry must
    // not open a second connection behind the new one.
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.close();
      this.ws = null;
    }
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    this.playerId = resume?.playerId ?? '';
    this.resumeToken = resume?.token ?? '';
    this.latest = null;
    this.online = false;
    this.pendingRoom = room;
    this.name = name;
    this.preferRole = preferRole;
    this.preferCombat = preferCombat;
    this.preferSpawn = preferSpawn;
    this.fatal = false;
    this.removed = false;
    this.attempts = 0;
    this.retryDelayOverrideMs = null;
    this.startWatchdog();
    this.open();
  }

  /** Test hook: drop the socket to exercise the reconnect path. An optional
   * minimum first-retry delay holds the disconnected state longer for capture. */
  debugDrop(minRetryDelayMs?: number): void {
    if (minRetryDelayMs != null) this.retryDelayOverrideMs = minRetryDelayMs;
    this.ws?.close();
  }

  private open(): void {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const url = `${proto}://${location.hostname}:${SERVER_PORT}/ws?room=${encodeURIComponent(this.pendingRoom)}`;
    this.ws = new WebSocket(url);
    this.ws.onopen = () => {
      // Only request the seat here. `online` flips on welcome, so a rejected
      // resume can never look like a successful reconnect.
      this.send({
        type: 'join',
        name: this.name,
        preferRole: this.preferRole,
        preferCombat: this.preferCombat,
        preferSpawn: this.preferSpawn,
        resumeId: this.playerId || undefined,
        resumeToken: this.resumeToken || undefined,
      });
    };
    this.ws.onmessage = (ev) => {
      this.lastMessageAt = Date.now();
      let msg: ServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as ServerMessage;
      } catch {
        return;
      }
      if (msg.type === 'welcome') {
        this.playerId = msg.playerId;
        this.resumeToken = msg.resumeToken;
        this.room = msg.room;
        this.latest = msg.snapshot;
        this.timeOffset = msg.snapshot.serverTime - Date.now();
        this.online = true;
        this.epoch++;
        this.attempts = 0;
        if (this.retryTimer) {
          clearTimeout(this.retryTimer);
          this.retryTimer = null;
        }
        this.onStatus('open');
      } else if (msg.type === 'snapshot') {
        this.latest = msg;
        const sample = msg.serverTime - Date.now();
        this.timeOffset = this.timeOffset * 0.9 + sample * 0.1;
      } else if (msg.type === 'event') {
        this.onEvent(msg.event);
      } else if (msg.type === 'removed') {
        // Kick / voluntary leave: drop the local seat so the HUD stops drawing
        // and the join screen returns; the close handler must not retry.
        this.removed = true;
        this.dropSeat();
        this.onStatus('removed', msg.message);
      } else if (msg.type === 'error') {
        // Only server-flagged fatal errors stop the retry loop; transient
        // rejections like "need 2 players" stay retryable. A fatal request can
        // never succeed by retrying: drop the seat (HUD stops, no stale
        // snapshot) and let main.ts return to the join screen.
        if (msg.fatal) {
          this.fatal = true;
          this.dropSeat();
          this.ws?.close();
        }
        this.onStatus('error', msg.message, msg.code);
      }
    };
    this.ws.onclose = () => {
      this.online = false;
      this.onStatus('closed');
      if (this.playerId && !this.fatal && !this.removed) this.scheduleRetry();
    };
    this.ws.onerror = () => this.onStatus('error', '无法连接服务器');
  }

  /** Forget the local seat so the HUD stops rendering and no retry can fire. */
  private dropSeat(): void {
    this.online = false;
    this.latest = null;
    this.playerId = '';
    this.resumeToken = '';
  }

  /** Snapshots arrive at RULES.broadcastHz (15Hz), so a live seat silent for
   * 3s means the socket died without a close event (NAT timeout, suspended
   * tab). Force-close it so the normal onclose path shows the overlay and
   * retries. Created once; after fatal/removed `online` is false, so it idles. */
  private startWatchdog(): void {
    if (this.watchdog) return;
    this.watchdog = setInterval(() => {
      if (
        this.online &&
        this.ws?.readyState === WebSocket.OPEN &&
        Date.now() - this.lastMessageAt > 3000
      ) {
        this.ws.close();
      }
    }, 1000);
  }

  /** Exponential backoff (0.5s → 5s cap) inside the server's grace window. */
  private scheduleRetry(): void {
    if (this.retryTimer || this.fatal) return;
    this.attempts++;
    if (this.attempts > 20) {
      // ~87s of retries: far past the grace window, the seat is gone. Same
      // terminal state as a server fatal — back to the join screen.
      this.fatal = true;
      this.dropSeat();
      this.onStatus('error', '自动重连失败，请重新加入');
      return;
    }
    const base = Math.min(5000, 500 * 2 ** Math.min(this.attempts - 1, 4));
    const delay =
      this.retryDelayOverrideMs != null ? Math.max(base, this.retryDelayOverrideMs) : base;
    this.retryDelayOverrideMs = null;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, delay);
  }

  send(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  /** Estimated server clock, ms. */
  serverNow(): number {
    return Date.now() + this.timeOffset;
  }

  me() {
    return this.latest?.players.find((p) => p.id === this.playerId) ?? null;
  }
}
