import {
  RULES,
  TELEPORT_GAP_PX,
  TILE,
  TrailBuffer,
  abilityFor,
  attackDefFor,
  blinkLanding,
  bondTargetFor,
  canCapture,
  isWallTile,
  moveWithCollision,
  speedMultFor,
  stepVelocity,
  type PlayerState,
  type Point,
  type Velocity,
} from '@hideseek/shared';
import type { Net } from './net';

interface View {
  x: number;
  y: number;
  dir: number;
}

/**
 * Client-side game logic: local movement with wall collision, remote-player
 * smoothing, trail recording from the broadcast stream, and the seeker's
 * capture detection. The server only relays positions and records outcomes.
 */
export class Game {
  local: View = { x: 800, y: 600, dir: 0 };
  vel: Velocity = { x: 0, y: 0 };
  views = new Map<string, View>();
  trails = new Map<string, TrailBuffer>();
  captureTargetId: string | null = null;
  /** Bond (命运共同体): farthest teammate in range, or null (button stays dark). */
  bondTargetId: string | null = null;
  /** Blink (闪现): gold-dot landing preview while the skill is ready. */
  flashTarget: Point | null = null;

  private keys = new Set<string>();
  private inputBlocked = false;
  private sendAccum = 0;
  private lastRoundId = -1;
  private lastPhase = '';
  private lastEpoch = -1;

  constructor(private net: Net) {
    window.addEventListener('keydown', (e) => {
      if (this.inputBlocked) return;
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) {
        e.preventDefault();
      }
      // Function keys dispatch through the reserved semantic slots (I/O/P);
      // see shared/src/input.ts. I = either role's drawn attack skill, O =
      // escape skill, P = seeker capture (hider P stays a no-op).
      const me = this.net.me();
      if (!e.repeat && me) {
        const ability = abilityFor(me.role, e.code);
        if (ability === 'capture') this.action();
        else if (ability === 'escapeSkill') this.useSkill('escape');
        else if (ability === 'attackSkill') this.useSkill('attack');
      }
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  /** A UI modal (help page) owns the keyboard: game keys are ignored while
   * open, and held keys are dropped so the player coasts to a stop. */
  setInputBlocked(blocked: boolean): void {
    this.inputBlocked = blocked;
    if (blocked) this.keys.clear();
  }

  /** P (special slot) / on-screen button: capture (seeker only). */
  action(): void {
    const me = this.net.me();
    const snap = this.net.latest;
    if (!me || !snap || snap.round.phase !== 'playing' || me.captured) return;
    if (this.net.serverNow() < snap.round.startsAt) return; // countdown lock
    if (me.role === 'seeker' && this.captureTargetId) {
      this.net.send({ type: 'capture', targetId: this.captureTargetId });
    }
  }

  /** Skill slot / on-screen button: escape (O) = hider 无痕 / seeker
   * 众神之父赐我视野; attack (I) = EITHER role's drawn attack skill. */
  useSkill(slot: 'attack' | 'escape'): void {
    const me = this.net.me();
    const snap = this.net.latest;
    if (!me || !snap || snap.round.phase !== 'playing' || me.captured) return;
    const now = this.net.serverNow();
    if (now < snap.round.startsAt) return;
    if (slot === 'escape') {
      if (now < me.skillReadyAt) return;
    } else {
      if (!me.attackSkill || now < me.attackReadyAt) return;
      // Bond cannot whiff: it only fires with a teammate inside the range.
      if (me.attackSkill === 'bond' && !this.bondTargetId) return;
    }
    this.net.send({ type: 'skill', slot });
  }

  /** Server-authoritative teleport (blink/bond): resync the local view to the
   * landing the server broadcast; the next periodic move report matches it. */
  applyTeleport(x: number, y: number): void {
    this.local.x = x;
    this.local.y = y;
    this.vel = { x: 0, y: 0 };
  }

  update(dt: number): void {
    const snap = this.net.latest;
    const me = this.net.me();
    if (!snap || !me) return;
    // Socket down: freeze everything; the reconnect overlay owns the screen.
    if (!this.net.online) {
      this.vel = { x: 0, y: 0 };
      return;
    }
    // Reconnect welcome: resync local position to the server's kept seat.
    if (this.net.epoch !== this.lastEpoch) {
      this.lastEpoch = this.net.epoch;
      this.local = { x: me.x, y: me.y, dir: me.dir };
      this.vel = { x: 0, y: 0 };
    }

    // New round or phase change: resync local position and clear trails.
    if (snap.round.roundId !== this.lastRoundId || snap.round.phase !== this.lastPhase) {
      this.lastRoundId = snap.round.roundId;
      this.lastPhase = snap.round.phase;
      this.local = { x: me.x, y: me.y, dir: me.dir };
      this.vel = { x: 0, y: 0 };
      this.views.clear();
      for (const t of this.trails.values()) t.clear();
      this.captureTargetId = null;
      this.bondTargetId = null;
      this.flashTarget = null;
    }

    const playing = snap.round.phase === 'playing';
    const serverNow = this.net.serverNow();
    const unlocked = serverNow >= snap.round.startsAt;

    // --- local movement -------------------------------------------------
    if (playing && !me.captured && unlocked) {
      let ix = 0;
      let iy = 0;
      if (!this.inputBlocked) {
        if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) iy -= 1;
        if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) iy += 1;
        if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) ix -= 1;
        if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) ix += 1;
      }
      const speedMult = speedMultFor(me, serverNow, snap.players);
      if (speedMult === 0) {
        // 君临天下: hard freeze — velocity zeroes at once, no friction coast.
        this.vel = { x: 0, y: 0 };
      } else {
        this.vel = stepVelocity(this.vel, ix, iy, dt, me.role, speedMult);
        const moved = moveWithCollision(
          this.local.x,
          this.local.y,
          this.vel.x * dt,
          this.vel.y * dt,
          RULES.playerRadius,
        );
        // Slide along walls: keep the tangential part of velocity, drop only the
        // part pushing into a contact. A head-on corner assist redirects momentum
        // around the vertex so the player squeezes past instead of stopping dead.
        if (moved.cornerAssist) {
          const sp = Math.hypot(this.vel.x, this.vel.y);
          this.vel = { x: moved.cornerAssist.x * sp, y: moved.cornerAssist.y * sp };
        } else {
          for (const n of moved.normals) {
            const into = this.vel.x * n.x + this.vel.y * n.y;
            if (into < 0) {
              this.vel.x -= n.x * into;
              this.vel.y -= n.y * into;
            }
          }
        }
        this.local.x = moved.x;
        this.local.y = moved.y;
        if (Math.hypot(this.vel.x, this.vel.y) > 10) {
          this.local.dir = Math.atan2(this.vel.y, this.vel.x);
        }
      }
      this.sendAccum += dt;
      if (this.sendAccum >= 1 / RULES.positionSendHz) {
        this.sendAccum = 0;
        this.net.send({ type: 'move', x: this.local.x, y: this.local.y, dir: this.local.dir });
      }
    } else if (playing && !unlocked) {
      this.vel = { x: 0, y: 0 }; // start countdown: movement locked
    }

    // --- remote smoothing + trails --------------------------------------
    const now = performance.now();
    const smooth = 1 - Math.exp(-14 * dt);
    for (const p of snap.players) {
      if (p.id === me.id) {
        this.pushTrail(p, this.local.x, this.local.y, now, serverNow, playing && unlocked);
        continue;
      }
      let view = this.views.get(p.id);
      if (!view) {
        view = { x: p.x, y: p.y, dir: p.dir };
        this.views.set(p.id, view);
      }
      // Teleports (blink/bond) snap instead of smearing across the map.
      if (Math.hypot(p.x - view.x, p.y - view.y) > TELEPORT_GAP_PX) {
        view.x = p.x;
        view.y = p.y;
      } else {
        view.x += (p.x - view.x) * smooth;
        view.y += (p.y - view.y) * smooth;
      }
      view.dir = p.dir;
      this.pushTrail(p, p.x, p.y, now, serverNow, playing && unlocked);
    }

    // --- seeker capture detection ----------------------------------------
    this.captureTargetId = null;
    if (playing && me.role === 'seeker' && !me.captured) {
      let best: PlayerState | null = null;
      let bestDist = Infinity;
      for (const p of snap.players) {
        if (p.role !== 'hider' || p.captured) continue;
        if (canCapture(this.local, p)) {
          const d = Math.hypot(p.x - this.local.x, p.y - this.local.y);
          if (d < bestDist) {
            bestDist = d;
            best = p;
          }
        }
      }
      this.captureTargetId = best?.id ?? null;
    }

    // --- hider combat-skill targeting (I slot) -------------------------------
    this.bondTargetId = null;
    this.flashTarget = null;
    if (playing && me.role === 'hider' && !me.captured && unlocked && me.attackSkill) {
      const def = attackDefFor(me.role, me.attackSkill);
      if (def?.needsTeammate) {
        this.bondTargetId = bondTargetFor(me.id, this.local, snap.players)?.id ?? null;
      }
      if (def && me.attackSkill === 'blink' && serverNow >= me.attackReadyAt) {
        this.flashTarget = blinkLanding(
          this.local.x,
          this.local.y,
          this.local.dir,
          def.rangePx ?? 0,
        );
      }
    }
  }

  private pushTrail(
    p: PlayerState,
    x: number,
    y: number,
    now: number,
    serverNow: number,
    playing: boolean,
  ): void {
    if (p.role !== 'hider') return; // only hiders leave trails
    let buffer = this.trails.get(p.id);
    if (!buffer) {
      buffer = new TrailBuffer();
      this.trails.set(p.id, buffer);
    }
    if (playing && !p.captured && p.connected) {
      buffer.push(x, y, now, p.skillUntil > serverNow);
    } else {
      buffer.prune(now); // dropped players freeze: let their trail expire
    }
  }

  /** Display position for any player (local is authoritative, remotes smoothed). */
  viewOf(p: PlayerState): View {
    if (p.id === this.net.playerId) return this.local;
    return this.views.get(p.id) ?? { x: p.x, y: p.y, dir: p.dir };
  }

  // --- test hooks (used by the screenshot script) -------------------------
  teleport(x: number, y: number): void {
    this.local.x = x;
    this.local.y = y;
    this.vel = { x: 0, y: 0 };
    this.net.send({ type: 'move', x, y, dir: this.local.dir });
  }

  /** Center of the nearest walkable tile (spiral search) — map-agnostic bots. */
  nearestFloor(x: number, y: number): { x: number; y: number } {
    const c0 = Math.floor(x / TILE);
    const r0 = Math.floor(y / TILE);
    for (let rad = 0; rad <= 60; rad++) {
      for (let dr = -rad; dr <= rad; dr++) {
        for (let dc = -rad; dc <= rad; dc++) {
          if (Math.max(Math.abs(dc), Math.abs(dr)) !== rad) continue;
          const c = c0 + dc;
          const r = r0 + dr;
          if (!isWallTile(c, r)) return { x: (c + 0.5) * TILE, y: (r + 0.5) * TILE };
        }
      }
    }
    return { x, y };
  }
}
