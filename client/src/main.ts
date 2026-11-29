import { hasLineOfSight, type GameEvent, type Role } from '@hideseek/shared';
import { Net } from './net';
import { Game } from './game';
import { Renderer } from './render';

declare global {
  interface Window {
    __test?: {
      teleport: (x: number, y: number) => void;
      nearestFloor: (x: number, y: number) => { x: number; y: number };
      action: () => void;
      skill: () => void;
      drop: (minRetryDelayMs?: number) => void;
      debugEnd: (result: 'seeker_win' | 'hiders_win') => void;
      los: (ax: number, ay: number, bx: number, by: number) => boolean;
      start: () => void;
      toLobby: () => void;
      state: () => unknown;
    };
  }
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const canvas = $<HTMLCanvasElement>('game');
const hud = $('hud');
const joinOverlay = $('join');
const lobbyOverlay = $('lobby');
const endedOverlay = $('ended');
const disconnectOverlay = $('disconnect');
const joinBtn = $<HTMLButtonElement>('joinBtn');
const nameInput = $<HTMLInputElement>('nameInput');
const roomInput = $<HTMLInputElement>('roomInput');
const startBtn = $<HTMLButtonElement>('startBtn');
const againBtn = $<HTMLButtonElement>('againBtn');
const lobbyBtn = $<HTMLButtonElement>('lobbyBtn');
const skillBtn = $<HTMLButtonElement>('skillBtn');
const seekerSkillBtn = $<HTMLButtonElement>('seekerSkillBtn');
const captureBtn = $<HTMLButtonElement>('captureBtn');
const playerList = $<HTMLUListElement>('playerList');
const toasts = $('toasts');

const params = new URLSearchParams(location.search);
const net = new Net();
const game = new Game(net);
const renderer = new Renderer(canvas);

function toast(text: string): void {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  toasts.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

function nameOf(id: string): string {
  return net.latest?.players.find((p) => p.id === id)?.name ?? '???';
}

net.onEvent = (event: GameEvent) => {
  switch (event.type) {
    case 'capture':
      toast(`「${nameOf(event.seekerId)}」抓住了「${nameOf(event.targetId)}」！`);
      break;
    case 'skill': {
      const role = net.latest?.players.find((p) => p.id === event.playerId)?.role;
      toast(
        role === 'seeker'
          ? `「${nameOf(event.playerId)}」发动鹰眼：3s 无迷雾 + 镜头拉远 ×3`
          : `「${nameOf(event.playerId)}」发动无痕技能（5 秒）`,
      );
      break;
    }
    case 'round_start':
      toast('回合开始！');
      break;
    case 'player_joined':
      toast(`「${event.name}」加入了房间`);
      break;
    case 'player_left':
      toast(`「${nameOf(event.playerId)}」离开了房间`);
      break;
    case 'player_disconnected':
      toast(`「${nameOf(event.playerId)}」掉线，30 秒内可重连`);
      break;
    case 'player_reconnected':
      toast(`「${nameOf(event.playerId)}」已重连`);
      break;
  }
};

net.onStatus = (status, message) => {
  if (status === 'open') {
    disconnectOverlay.classList.add('hidden');
    $('disconnectDetail').textContent = '正在自动重连…（30 秒内恢复可保留角色与位置）';
  }
  if (status === 'error' && message) {
    toast(message);
    if (net.playerId) {
      $('disconnectDetail').textContent = `${message}（自动重连已停止，请刷新）`;
    }
  }
  if (status === 'closed' && net.playerId) {
    disconnectOverlay.classList.remove('hidden');
  }
  if ((status === 'error' || status === 'closed') && !net.playerId) {
    joinBtn.disabled = false;
    joinBtn.textContent = '加入房间';
  }
};

function join(): void {
  const name = nameInput.value.trim() || `玩家${Math.floor(Math.random() * 900 + 100)}`;
  const room = roomInput.value.trim() || '1';
  joinBtn.disabled = true;
  joinBtn.textContent = '连接中…';
  const preferRole = params.get('role') as Role | null;
  net.connect(room, name, preferRole ?? undefined);
}

joinBtn.addEventListener('click', join);
roomInput.addEventListener('keydown', (e) => e.key === 'Enter' && join());
nameInput.addEventListener('keydown', (e) => e.key === 'Enter' && join());
startBtn.addEventListener('click', () => net.send({ type: 'start' }));
againBtn.addEventListener('click', () => net.send({ type: 'start' }));
lobbyBtn.addEventListener('click', () => net.send({ type: 'toLobby' }));
skillBtn.addEventListener('click', () => game.useSkill());
seekerSkillBtn.addEventListener('click', () => game.useSkill());
captureBtn.addEventListener('click', () => game.action());

// URL-driven auto join, used by the screenshot bots.
nameInput.value = params.get('name') ?? '';
roomInput.value = params.get('room') ?? '1';
if (params.get('auto') === '1' && params.get('name')) join();

if (params.get('test') === '1') {
  window.__test = {
    teleport: (x, y) => game.teleport(x, y),
    nearestFloor: (x, y) => game.nearestFloor(x, y),
    action: () => game.action(),
    skill: () => game.useSkill(),
    drop: (minRetryDelayMs) => net.debugDrop(minRetryDelayMs),
    debugEnd: (result) => net.send({ type: 'debug_end', result }),
    los: (ax, ay, bx, by) => hasLineOfSight({ x: ax, y: ay }, { x: bx, y: by }),
    start: () => net.send({ type: 'start' }),
    toLobby: () => net.send({ type: 'toLobby' }),
    state: () => ({
      playerId: net.playerId,
      phase: net.latest?.round.phase,
      roundId: net.latest?.round.roundId,
      me: net.me(),
      players: net.latest?.players,
      captureTargetId: game.captureTargetId,
      round: net.latest?.round,
      serverNow: net.serverNow(),
      trailOldestAgeMs: (() => {
        const b = game.trails.get(net.playerId);
        const pts = b ? b.getPoints(performance.now()) : [];
        return pts.length ? performance.now() - pts[0].t : 0;
      })(),
    }),
  };
}

let lastPlayerSig = '';

function updateHud(): void {
  const snap = net.latest;
  const me = net.me();
  if (!snap || !me) return;

  const phase = snap.round.phase;
  joinOverlay.classList.toggle('hidden', true);
  lobbyOverlay.classList.toggle('hidden', phase !== 'lobby');
  endedOverlay.classList.toggle('hidden', phase !== 'ended');
  hud.classList.toggle('hidden', phase === 'lobby');

  $('roomLabel').textContent = `房间 ${snap.room}`;
  $('lobbyRoom').textContent = `· ${snap.room}`;

  if (phase === 'lobby') {
    const sig = snap.players.map((p) => p.id + p.name).join('|');
    if (sig !== lastPlayerSig) {
      lastPlayerSig = sig;
      playerList.innerHTML = '';
      for (const p of snap.players) {
        const li = document.createElement('li');
        const suffix = !p.connected ? '（掉线）' : p.id === me.id ? '（你）' : '';
        li.textContent = p.name + suffix;
        playerList.appendChild(li);
      }
    }
    return;
  }

  const badge = $('roleBadge');
  badge.textContent = me.role === 'seeker' ? '追击者' : '逃跑者';
  badge.classList.toggle('badge-seeker', me.role === 'seeker');
  badge.classList.toggle('badge-hider', me.role === 'hider');

  const serverNow = net.serverNow();
  if (phase === 'playing') {
    // Round clock starts at unlock; during the countdown it stays at full time.
    const remain = Math.max(0, snap.round.endsAt - Math.max(serverNow, snap.round.startsAt));
    const s = Math.ceil(remain / 1000);
    $('timer').textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  } else {
    $('timer').textContent = '已结束';
  }
  const hiders = snap.players.filter((p) => p.role === 'hider');
  $('aliveCount').textContent = `逃跑者 ${hiders.filter((p) => !p.captured).length}/${hiders.length}`;

  // Start countdown: big number while movement is locked.
  const locked = phase === 'playing' && serverNow < snap.round.startsAt;
  const countdown = $('countdown');
  countdown.classList.toggle('hidden', !locked);
  if (locked) {
    countdown.firstElementChild!.textContent = String(
      Math.ceil((snap.round.startsAt - serverNow) / 1000),
    );
  }

  // Action buttons: capture + eagle-eye for seekers, no-trail for hiders.
  const active = me.skillUntil > serverNow;
  const cd = Math.max(0, me.skillReadyAt - serverNow);
  const unlocked = serverNow >= snap.round.startsAt;
  skillBtn.classList.toggle('hidden', me.role !== 'hider');
  seekerSkillBtn.classList.toggle('hidden', me.role !== 'seeker');
  captureBtn.classList.toggle('hidden', me.role !== 'seeker');
  if (me.role === 'seeker') {
    const lit = !!game.captureTargetId && phase === 'playing' && !me.captured;
    captureBtn.disabled = !lit;
    captureBtn.classList.toggle('capture-lit', lit);
    seekerSkillBtn.disabled = !unlocked || active || cd > 0 || me.captured || phase !== 'playing';
    seekerSkillBtn.classList.toggle('skill-active', active);
    seekerSkillBtn.classList.toggle('skill-ready', !active && cd === 0 && unlocked && !me.captured);
    seekerSkillBtn.childNodes[0].textContent = active
      ? '鹰眼中…'
      : cd > 0
        ? `冷却 ${Math.ceil(cd / 1000)}s`
        : '鹰眼视野';
  } else {
    // Not disabled while active: the shimmer state must stay fully visible;
    // pressing during the active window is a no-op (server rejects it).
    skillBtn.disabled = (!active && cd > 0) || me.captured || phase !== 'playing' || !unlocked;
    skillBtn.classList.toggle('skill-active', active);
    skillBtn.classList.toggle('skill-ready', !active && cd === 0 && !me.captured);
    skillBtn.childNodes[0].textContent = active
      ? '无痕中…'
      : cd > 0
        ? `冷却 ${Math.ceil(cd / 1000)}s`
        : '无痕技能';
  }

  if (phase === 'ended') {
    const seekerWin = snap.round.result === 'seeker_win';
    $('resultTitle').textContent = seekerWin ? '追击者获胜！' : '逃跑者获胜！';
    const iWon = (me.role === 'seeker') === seekerWin;
    $('resultDetail').textContent = seekerWin
      ? `所有逃跑者都被抓住了。${iWon ? '你赢了！' : '再接再厉。'}`
      : `时间到，仍有逃跑者存活。${iWon ? '你赢了！' : '再接再厉。'}`;
  }
}

let last = performance.now();
function frame(t: number): void {
  const dt = Math.min(0.05, (t - last) / 1000);
  last = t;
  game.update(dt);
  renderer.draw(game, net);
  updateHud();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
