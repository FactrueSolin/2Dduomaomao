import {
  COLS,
  ROWS,
  RULES,
  ROOM_LABELS,
  TILE,
  WORLD_H,
  WORLD_W,
  attackDefFor,
  displayName,
  hasLineOfSight,
  isWallTile,
  isMaintTile,
  nightfallFactorAt,
  raycastWall,
  seekerVisionAt,
  type TrailPoint,
} from '@hideseek/shared';
import type { Game } from './game';
import type { Net } from './net';

interface Viewport {
  scale: number;
  ox: number;
  oy: number;
}

const COLORS = {
  bg: '#f8fafc',
  wall: '#1e293b',
  floor: '#f1f5f9',
  floorLine: '#e2e8f0',
  maint: '#fde68a',
  maintLine: '#fcd34d',
  seeker: '#ef4444',
  hider: '#10b981',
  captured: '#9ca3af',
  trailOther: '#38bdf8',
  trailSelf: '#34d399',
};

/**
 * Canvas renderer. Vision has NO distance cap: fog is pure wall occlusion
 * (unlimited DDA rays), so a target any distance away is visible if no wall
 * blocks the line. Seekers get a dark fog outside their visibility polygon;
 * hiders see the map under a *thin* fog using the seeker's exact polygon
 * (bright inside, hazy outside) so they know the seeker's blind spots. The
 * eagle-eye skill zooms the seeker's camera out (map appears smaller) AND
 * clears every fog layer in sync, then restores both. Hiders and their trails
 * are culled wherever the seeker has no line of sight, and fade back in as
 * eagle-eye clears the fog. During the seeker's 黑夜降临, every hider instead
 * sees ONLY themselves and their own trail under their own deep wall-occlusion
 * fog (color darkened by RULES.nightfallFogDarken); the seeker, other hiders
 * and the seeker's visibility polygon are all hidden. The switch ramps over
 * visionRampMs (fog crossfade + entity fade), never snapping, so the player
 * keeps their sense of position. Everything is client-side.
 */
export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private mapLayer: HTMLCanvasElement;
  private fog: HTMLCanvasElement;
  private fogCtx: CanvasRenderingContext2D;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.fog = document.createElement('canvas');
    this.fogCtx = this.fog.getContext('2d')!;
    this.mapLayer = this.buildMapLayer();
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  private resize(): void {
    this.canvas.width = window.innerWidth;
    this.canvas.height = window.innerHeight;
    this.fog.width = this.canvas.width;
    this.fog.height = this.canvas.height;
  }

  private buildMapLayer(): HTMLCanvasElement {
    const layer = document.createElement('canvas');
    layer.width = WORLD_W;
    layer.height = WORLD_H;
    const ctx = layer.getContext('2d')!;
    for (let row = 0; row < ROWS; row++) {
      for (let col = 0; col < COLS; col++) {
        const wall = isWallTile(col, row);
        const maint = isMaintTile(col, row);
        ctx.fillStyle = wall ? COLORS.wall : maint ? COLORS.maint : COLORS.floor;
        ctx.fillRect(col * TILE, row * TILE, TILE, TILE);
        if (!wall) {
          ctx.strokeStyle = maint ? COLORS.maintLine : COLORS.floorLine;
          ctx.lineWidth = 1;
          ctx.strokeRect(col * TILE + 0.5, row * TILE + 0.5, TILE - 1, TILE - 1);
        }
      }
    }
    ctx.fillStyle = 'rgba(100,116,139,0.45)';
    ctx.font = '600 22px Inter, "Segoe UI", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const label of ROOM_LABELS) {
      ctx.fillText(label.name, label.x, label.y);
    }
    return layer;
  }

  /**
   * Both roles share the same follow camera and baseline 1:1 viewport. The
   * seeker's eagle-eye skill zooms OUT (scale < 1) to reveal a larger area;
   * the hider's camera stays 1:1 (no fog distance cap either).
   */
  private viewport(game: Game, scale: number): Viewport {
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const viewW = cw / scale;
    const viewH = ch / scale;
    const pos = game.local;
    const camX =
      viewW >= WORLD_W ? (WORLD_W - viewW) / 2 : Math.max(0, Math.min(WORLD_W - viewW, pos.x - viewW / 2));
    const camY =
      viewH >= WORLD_H ? (WORLD_H - viewH) / 2 : Math.max(0, Math.min(WORLD_H - viewH, pos.y - viewH / 2));
    return { scale, ox: -camX * scale, oy: -camY * scale };
  }

  draw(game: Game, net: Net): void {
    const snap = net.latest;
    const me = net.me();
    const ctx = this.ctx;
    const cw = this.canvas.width;
    const ch = this.canvas.height;
    const now = performance.now();
    const serverNow = net.serverNow();

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, cw, ch);
    if (!snap) return;

    const meVis =
      me?.role === 'seeker' ? seekerVisionAt(me.skillUntil, me.blindUntil, serverNow) : null;
    const vp = this.viewport(game, meVis ? meVis.zoom : 1);
    // Screen-constant sizes: at the hider's fit-whole-map zoom, players and
    // labels would otherwise shrink to a few pixels.
    const inv = 1 / vp.scale;
    const drawR = Math.max(RULES.playerRadius, 5 * inv);
    ctx.setTransform(vp.scale, 0, 0, vp.scale, vp.ox, vp.oy);

    ctx.drawImage(this.mapLayer, 0, 0);

    const playing = snap.round.phase === 'playing';
    // 黑夜降临 (hider side): the seeker's attack window replaces the hider's
    // seeker-polygon thin fog with their OWN deep fog and hides every other
    // entity. nightfallFactor ramps 0 -> 1 -> 1 -> 0 over visionRampMs at the
    // window edges (nightfallFactorAt), so the darkness crossfades in/out
    // instead of snapping over the player.
    const nightfallSeeker =
      me?.role === 'hider' ? snap.players.find((p) => p.role === 'seeker') : undefined;
    const nightfallFactor =
      playing && nightfallSeeker?.attackSkill === 'nightfall'
        ? nightfallFactorAt(nightfallSeeker.attackUntil, serverNow)
        : 0;

    // Hider entities (players + trails) are invisible inside the seeker's fog:
    // only a clear wall-occlusion line of sight reveals them. Eagle-eye clears
    // the fog, so occluded entities fade back in sync with it (reveal goes
    // 0 -> 1 as fogFactor goes 1 -> 0). Outside the seeker's fog everything
    // renders normally (hider thin fog stays translucent, settlement is clear).
    const seekerFog =
      me && me.role === 'seeker' && playing && !me.captured ? meVis : null;
    const reveal = seekerFog ? 1 - seekerFog.fogFactor : 1;
    const cullHiders = !!seekerFog && reveal < 0.99;
    const eye = game.local;
    // Blind caps vision to the capture circle: entities outside it are hidden
    // even with a clear line of sight (walls still occlude inside it too).
    const visionRadius = seekerFog?.visionRadius ?? null;
    const sees = (pt: { x: number; y: number }): boolean =>
      hasLineOfSight(eye, pt) &&
      (visionRadius == null || Math.hypot(pt.x - eye.x, pt.y - eye.y) <= visionRadius);

    // --- trails (hiders only) ---------------------------------------------
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const p of snap.players) {
      const buffer = game.trails.get(p.id);
      if (!buffer) continue;
      const points = buffer.getPoints(now);
      // Per-point line of sight from the seeker. A segment draws when either
      // endpoint is visible, so the trail runs right up to the fog boundary;
      // fully occluded segments fade with the eagle-eye reveal instead.
      const vis = cullHiders ? points.map((pt) => sees(pt)) : null;
      const color = p.id === net.playerId ? COLORS.trailSelf : COLORS.trailOther;
      // Nightfall fades every pre-fog trail out with the ramp; your own trail
      // is re-drawn AFTER the deep fog (below) so it stays fully readable.
      const mul = 1 - nightfallFactor;
      if (mul <= 0.01) continue;
      this.strokeTrail(points, vis, reveal, inv, now, color, mul);
    }
    ctx.globalAlpha = 1;

    // --- hider combat-skill range circles (致盲/减速/命运共同体) --------------
    // Shown while the skill is ready; bond's circle turns emerald only when a
    // teammate is inside (the skill cannot whiff).
    const unlocked = serverNow >= snap.round.startsAt;
    if (me?.role === 'hider' && playing && !me.captured && unlocked && me.attackSkill) {
      const def = attackDefFor(me.role, me.attackSkill);
      if (def?.showRange && def.rangePx && serverNow >= me.attackReadyAt) {
        const lit = !def.needsTeammate || !!game.bondTargetId;
        ctx.strokeStyle = lit ? 'rgba(16,185,129,0.55)' : 'rgba(148,163,184,0.5)';
        ctx.lineWidth = 2 * inv;
        ctx.setLineDash([6 * inv, 6 * inv]);
        ctx.beginPath();
        ctx.arc(game.local.x, game.local.y, def.rangePx, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // --- blink landing preview (gold dot) -----------------------------------
    if (game.flashTarget) {
      ctx.beginPath();
      ctx.arc(game.flashTarget.x, game.flashTarget.y, 4 * inv, 0, Math.PI * 2);
      ctx.fillStyle = '#f59e0b';
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.9)';
      ctx.lineWidth = 1.5 * inv;
      ctx.stroke();
    }

    // --- capture link --------------------------------------------------------
    if (game.captureTargetId) {
      const target = snap.players.find((p) => p.id === game.captureTargetId);
      if (target) {
        const tv = game.viewOf(target);
        ctx.strokeStyle = '#f59e0b';
        ctx.lineWidth = 2.5 * inv;
        ctx.beginPath();
        ctx.moveTo(game.local.x, game.local.y);
        ctx.lineTo(tv.x, tv.y);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(tv.x, tv.y, drawR + 7 * inv, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // --- players --------------------------------------------------------------
    for (const p of snap.players) {
      const v = game.viewOf(p);
      const r = drawR;
      let alpha = p.connected ? 1 : 0.45; // dropped players render ghosted
      // Nightfall fades the seeker and every other hider out with the ramp.
      if (nightfallFactor > 0 && p.id !== net.playerId) {
        alpha *= 1 - nightfallFactor;
        if (alpha <= 0.01) continue; // fully dark: draw nothing (label included)
      }
      if (cullHiders && p.role === 'hider') {
        alpha *= sees(v) ? 1 : reveal;
        if (alpha <= 0.01) continue; // fog-hidden: draw nothing (label included)
      }
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      ctx.arc(v.x, v.y, r, 0, Math.PI * 2);
      ctx.fillStyle = p.captured
        ? COLORS.captured
        : p.role === 'seeker'
          ? COLORS.seeker
          : COLORS.hider;
      ctx.fill();
      if (p.id === net.playerId) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2 * inv;
        ctx.beginPath();
        ctx.arc(v.x, v.y, r + 3 * inv, 0, Math.PI * 2);
        ctx.stroke();
      }
      // facing nub
      ctx.beginPath();
      ctx.arc(v.x + Math.cos(v.dir) * r, v.y + Math.sin(v.dir) * r, 4 * inv, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fill();
      if (p.captured) {
        ctx.strokeStyle = '#475569';
        ctx.lineWidth = 3 * inv;
        ctx.beginPath();
        ctx.moveTo(v.x - 6 * inv, v.y - 6 * inv);
        ctx.lineTo(v.x + 6 * inv, v.y + 6 * inv);
        ctx.moveTo(v.x + 6 * inv, v.y - 6 * inv);
        ctx.lineTo(v.x - 6 * inv, v.y + 6 * inv);
        ctx.stroke();
      }
      // skill-active shimmer (escape window or haste attack window)
      if ((p.skillUntil > serverNow || p.attackUntil > serverNow) && !p.captured) {
        ctx.strokeStyle = '#0ea5e9';
        ctx.lineWidth = 2 * inv;
        ctx.setLineDash([4 * inv, 4 * inv]);
        ctx.beginPath();
        ctx.arc(v.x, v.y, r + 8 * inv, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // seeker debuff rings: blind (dark) / slow (purple), visible to everyone
      if (p.role === 'seeker' && !p.captured && (p.blindUntil > serverNow || p.slowUntil > serverNow)) {
        ctx.strokeStyle = p.blindUntil > serverNow ? '#0f172a' : '#a855f7';
        ctx.lineWidth = 2 * inv;
        ctx.setLineDash([3 * inv, 5 * inv]);
        ctx.beginPath();
        ctx.arc(v.x, v.y, r + 12 * inv, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const label = displayName(p);
      ctx.fillStyle = '#334155';
      ctx.font = `${12 * inv}px Inter, "Segoe UI", "Microsoft YaHei", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(p.connected ? label : `${label}（掉线）`, v.x, v.y - r - 10 * inv);
      ctx.globalAlpha = 1;
    }

    // --- fog of war (seeker): wall occlusion only, no distance cap; the
    // eagle-eye ramp clears it fully while active ---------------------------
    if (me && meVis && playing && !me.captured) {
      const alpha = RULES.fogAlpha * meVis.fogFactor;
      if (alpha > 0.01) {
        this.drawFog(game.local.x, game.local.y, vp, alpha, meVis.visionRadius);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(this.fog, 0, 0);
      }
    }

    // --- thin fog (hider): the seeker's exact blind spots, lightly hazed -----
    // Same unlimited wall-occlusion polygon as the seeker's own fog at a thin
    // alpha, scaled by the same eagle-eye fog factor so it clears in sync.
    // During 黑夜降临 the seeker's polygon crossfades OUT while the hider's OWN
    // deep fog (color darkened by RULES.nightfallFogDarken) crossfades IN over
    // visionRampMs — the hider never sees the seeker's vision range in the
    // dark, and the fog never snaps over them.
    if (me?.role === 'hider' && playing) {
      if (nightfallSeeker && nightfallFactor < 0.99) {
        const v = seekerVisionAt(nightfallSeeker.skillUntil, nightfallSeeker.blindUntil, serverNow);
        const alpha = RULES.hiderThinFogAlpha * v.fogFactor * (1 - nightfallFactor);
        if (alpha > 0.01) {
          const sv = game.viewOf(nightfallSeeker);
          this.drawFog(sv.x, sv.y, vp, alpha, v.visionRadius);
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.drawImage(this.fog, 0, 0);
        }
      }
      if (nightfallFactor > 0.01) {
        this.drawFog(
          game.local.x,
          game.local.y,
          vp,
          RULES.fogAlpha * nightfallFactor,
          null,
          RULES.nightfallFogDarken,
        );
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(this.fog, 0, 0);
        // Own trail on top of the deep fog: you always see your own trail.
        const buffer = game.trails.get(net.playerId);
        if (buffer) {
          ctx.setTransform(vp.scale, 0, 0, vp.scale, vp.ox, vp.oy);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          this.strokeTrail(buffer.getPoints(now), null, 1, inv, now, COLORS.trailSelf, nightfallFactor);
          ctx.globalAlpha = 1;
        }
      }
    }
  }

  /** One trail polyline: age fade × fog reveal × `mul` (nightfall crossfade),
   * never bridging suppression gaps. `vis` carries per-point seeker LOS when
   * the seeker culls entities. */
  private strokeTrail(
    points: TrailPoint[],
    vis: boolean[] | null,
    reveal: number,
    inv: number,
    now: number,
    color: string,
    mul = 1,
  ): void {
    const ctx = this.ctx;
    ctx.strokeStyle = color;
    ctx.lineWidth = 5 * inv;
    for (let i = 1; i < points.length; i++) {
      if (points[i].gap) continue; // never bridge a no-trail suppression gap
      const factor = !vis || vis[i - 1] || vis[i] ? 1 : reveal;
      if (factor <= 0.01) continue; // fog-hidden: skip the stroke entirely
      const age = now - points[i].t;
      ctx.globalAlpha = Math.max(0, 1 - age / RULES.trailDurationMs) * 0.8 * factor * mul;
      ctx.beginPath();
      ctx.moveTo(points[i - 1].x, points[i - 1].y);
      ctx.lineTo(points[i].x, points[i].y);
      ctx.stroke();
    }
  }

  /**
   * Fog = dark overlay with a visibility-polygon hole. Rays are cast against
   * the wall grid out to the map diagonal (no radius cap), so vision stops only
   * at walls — a clear line is visible at any distance. A non-null radius
   * (blind debuff) additionally caps every ray to the capture circle. `darken`
   * scales the fog COLOR's RGB channels by (1 - darken) — 黑夜降临 deepens the
   * hider-side fog color by RULES.nightfallFogDarken.
   */
  private drawFog(
    px: number,
    py: number,
    vp: Viewport,
    alpha: number,
    radius: number | null = null,
    darken = 0,
  ): void {
    const ctx = this.fogCtx;
    const cw = this.fog.width;
    const ch = this.fog.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, cw, ch);
    const chan = (c: number) => Math.round(c * (1 - darken));
    ctx.fillStyle = `rgba(${chan(15)},${chan(23)},${chan(42)},${alpha})`;
    ctx.fillRect(0, 0, cw, ch);

    const maxDist = Math.hypot(WORLD_W, WORLD_H);
    const rays = 180;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    for (let i = 0; i <= rays; i++) {
      const angle = (i / rays) * Math.PI * 2;
      let d = raycastWall(px, py, angle, maxDist);
      if (radius != null) d = Math.min(d, radius);
      const x = (px + Math.cos(angle) * d) * vp.scale + vp.ox;
      const y = (py + Math.sin(angle) * d) * vp.scale + vp.oy;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
  }
}
