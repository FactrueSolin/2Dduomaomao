import {
  CAPTURE_INFO,
  COMBAT_SKILLS,
  FUNCTION_KEYS,
  NOTRAIL_SKILL,
  RULES,
  SEEKER_ATTACK_SKILLS,
  SEEKER_SKILL,
  activeSeekerAttack,
  attackDefFor,
  displayName,
  hasLineOfSight,
  isValidRoomCode,
  type AttackSkill,
  type GameEvent,
  type Role,
} from '@hideseek/shared';
import { Net } from './net';
import { Game } from './game';
import { Renderer } from './render';
import { renderHelp } from './help';

declare global {
  interface Window {
    __test?: {
      teleport: (x: number, y: number) => void;
      nearestFloor: (x: number, y: number) => { x: number; y: number };
      action: () => void;
      skill: () => void;
      attackSkill: () => void;
      drop: (minRetryDelayMs?: number) => void;
      debugEnd: (result: 'seeker_win' | 'hiders_win') => void;
      debugSkill: (skill: AttackSkill) => void;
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
const createBtn = $<HTMLButtonElement>('createBtn');
const nameInput = $<HTMLInputElement>('nameInput');
const roomInput = $<HTMLInputElement>('roomInput');
const startBtn = $<HTMLButtonElement>('startBtn');
const inviteBtn = $<HTMLButtonElement>('inviteBtn');
const leaveBtn = $<HTMLButtonElement>('leaveBtn');
const againBtn = $<HTMLButtonElement>('againBtn');
const lobbyBtn = $<HTMLButtonElement>('lobbyBtn');
const skillBtn = $<HTMLButtonElement>('skillBtn');
const attackSkillBtn = $<HTMLButtonElement>('attackSkillBtn');
const seekerSkillBtn = $<HTMLButtonElement>('seekerSkillBtn');
const captureBtn = $<HTMLButtonElement>('captureBtn');
const playerList = $<HTMLUListElement>('playerList');
const toasts = $('toasts');
const helpOverlay = $('help');
const helpBtn = $<HTMLButtonElement>('helpBtn');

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
  const p = net.latest?.players.find((pl) => pl.id === id);
  return p ? displayName(p) : '???';
}

/** Clipboard API needs a secure context; LAN play over plain http falls back
 * to the legacy execCommand path. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** Unambiguous lowercase alphabet (no i/l/o/0/1), 6 chars ≈ 887M codes. */
function randomRoomCode(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join('');
}

/** The user's chosen nickname persists across sessions and auto-fills every
 * name field until they edit it again. Only explicit user input is stored. */
const NAME_KEY = 'hideseek.name';
function loadName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}
function saveName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // storage unavailable (e.g. private mode): persistence is best-effort
  }
}

/** Resume credentials bind a seat to THIS TAB: refreshing inside the server's
 * grace window restores the same playerId/role/position (sessionStorage
 * survives reloads). Each tab stays an independent player — two windows in the
 * same room, and the screenshot bots sharing one browser context, must not
 * resume each other's seats. Cleared when the seat is removed or fatally
 * rejected — except 'seat-live' (server still sees the seat connected: keep
 * the credentials so a manual rejoin can resume once it drops). */
const sessionKey = (room: string): string => `hideseek.session.${room}`;
function loadSession(room: string): { playerId: string; token: string } | null {
  try {
    const raw = sessionStorage.getItem(sessionKey(room));
    if (!raw) return null;
    const saved = JSON.parse(raw) as { playerId?: unknown; resumeToken?: unknown };
    if (
      typeof saved.playerId === 'string' &&
      typeof saved.resumeToken === 'string' &&
      saved.playerId &&
      saved.resumeToken
    ) {
      return { playerId: saved.playerId, token: saved.resumeToken };
    }
    return null;
  } catch {
    return null;
  }
}
function saveSession(room: string, playerId: string, resumeToken: string): void {
  try {
    sessionStorage.setItem(sessionKey(room), JSON.stringify({ playerId, resumeToken }));
  } catch {
    // storage unavailable (e.g. private mode): persistence is best-effort
  }
}
function clearSession(room: string): void {
  try {
    sessionStorage.removeItem(sessionKey(room));
  } catch {
    // best-effort
  }
}

/** Room of the current/most recent join attempt: the session key to clear on
 * removed/fatal. net.room may still point at a previous room (a fatal fresh
 * join must not wipe another room's recoverable session). */
let joinRoom = '';

net.onEvent = (event: GameEvent) => {
  switch (event.type) {
    case 'capture':
      toast(`「${nameOf(event.seekerId)}」抓住了「${nameOf(event.targetId)}」！`);
      break;
    case 'skill': {
      // Blink/bond: the server's landing is authoritative for the caster.
      if (event.teleport && event.playerId === net.playerId) {
        game.applyTeleport(event.teleport.x, event.teleport.y);
      }
      const mine = event.playerId === net.playerId;
      const iAmSeeker = net.me()?.role === 'seeker';
      const who = `「${nameOf(event.playerId)}」`;
      switch (event.kind) {
        case 'seeker':
          toast(`${who}发动「${SEEKER_SKILL.name}」`);
          break;
        case 'notrail':
          toast(`${who}发动无痕技能（${NOTRAIL_SKILL.durationMs / 1000} 秒）`);
          break;
        case 'haste':
          toast(
            `${who}发动加速：${COMBAT_SKILLS.haste.durationMs / 1000}s 移速 +${Math.round((RULES.hasteSpeedMult - 1) * 100)}%`,
          );
          break;
        case 'blind':
          if (mine) {
            toast(
              event.hit
                ? `致盲命中！追击者视野缩小到捕捉范围 ${COMBAT_SKILLS.blind.durationMs / 1000}s`
                : '致盲未命中（超出范围或隔墙）',
            );
          } else if (iAmSeeker && event.hit) {
            toast(`你被致盲了！视野缩小到捕捉范围 ${COMBAT_SKILLS.blind.durationMs / 1000}s`);
          } else {
            toast(`${who}发动了致盲`);
          }
          break;
        case 'slow':
          if (mine) {
            toast(
              event.hit
                ? `减速命中！追击者移速下降 ${COMBAT_SKILLS.slow.durationMs / 1000}s`
                : '减速未命中（超出范围或隔墙）',
            );
          } else if (iAmSeeker && event.hit) {
            toast(`你被减速了！移速降低，持续 ${COMBAT_SKILLS.slow.durationMs / 1000}s`);
          } else {
            toast(`${who}发动了减速`);
          }
          break;
        case 'blink':
          toast(`${who}发动闪现`);
          break;
        case 'bond':
          toast(
            `${who}发动命运共同体，瞬移到「${event.targetId ? nameOf(event.targetId) : '队友'}」身边`,
          );
          break;
        case 'nightfall':
          toast(
            mine
              ? `黑夜降临！${SEEKER_ATTACK_SKILLS.nightfall.durationMs / 1000}s 内移速 +${Math.round((RULES.nightfallSpeedMult - 1) * 100)}%，所有逃跑者只能看见自己`
              : `${who}发动黑夜降临！你只能看见自己和自己的轨迹`,
          );
          break;
        case 'dominion':
          toast(
            mine
              ? `君临天下！所有逃跑者被禁锢 ${SEEKER_ATTACK_SKILLS.dominion.durationMs / 1000}s`
              : `你被君临天下禁锢了！无法移动 ${SEEKER_ATTACK_SKILLS.dominion.durationMs / 1000}s`,
          );
          break;
      }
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
    case 'player_kicked':
      toast(`「${nameOf(event.playerId)}」被房主移出房间`);
      break;
    case 'player_disconnected':
      toast(`「${nameOf(event.playerId)}」掉线，${RULES.reconnectGraceMs / 1000} 秒内可重连`);
      break;
    case 'player_reconnected':
      toast(`「${nameOf(event.playerId)}」已重连`);
      break;
  }
};

net.onStatus = (status, message, code) => {
  if (status === 'open') {
    // welcome arrived (fresh or resumed): the seat is live. Persist the resume
    // credentials so a page refresh inside the grace window keeps this seat.
    disconnectOverlay.classList.add('hidden');
    $('disconnectDetail').textContent = `正在自动重连…（${RULES.reconnectGraceMs / 1000} 秒内恢复可保留角色与位置）`;
    if (net.playerId && net.resumeToken) saveSession(net.room, net.playerId, net.resumeToken);
  }
  if (status === 'removed') {
    // Kicked / left: return to the join screen (rejoinable), not a fatal block.
    clearSession(joinRoom);
    showJoin(message);
  }
  if (status === 'error' && message) {
    if (net.fatal) {
      // Retry can never succeed: back to the join screen. 'seat-live' means
      // the server still sees this seat connected (disconnect race) — keep the
      // credentials so a manual rejoin can resume once it drops.
      if (code !== 'seat-live') clearSession(joinRoom);
      showJoin(message);
    } else {
      toast(message);
    }
  }
  if (status === 'closed' && net.playerId) {
    disconnectOverlay.classList.remove('hidden');
  }
  if ((status === 'error' || status === 'closed') && !net.playerId) {
    joinBtn.disabled = false;
    joinBtn.textContent = '加入房间';
    createBtn.disabled = false;
  }
};

/** Reset all in-game overlays back to the join card (after leave / kick). */
function showJoin(message?: string): void {
  joinOverlay.classList.remove('hidden');
  lobbyOverlay.classList.add('hidden');
  endedOverlay.classList.add('hidden');
  hud.classList.add('hidden');
  disconnectOverlay.classList.add('hidden');
  joinBtn.disabled = false;
  joinBtn.textContent = '加入房间';
  createBtn.disabled = false;
  lastPlayerSig = '';
  lastHostId = null;
  if (message) toast(message);
}

function join(): void {
  // In-flight guard: `disabled` blocks clicks but not Enter, and a second
  // join would leak the previous socket / spawn a ghost seat.
  if (joinBtn.disabled) return;
  const room = roomInput.value.trim() || '1';
  if (!isValidRoomCode(room)) {
    toast('房间号无效：仅字母/数字/_/-，1–16 位');
    return;
  }
  const typed = nameInput.value.trim();
  if (typed) saveName(typed);
  const name = typed || `玩家${Math.floor(Math.random() * 900 + 100)}`;
  joinBtn.disabled = true;
  createBtn.disabled = true;
  joinBtn.textContent = '连接中…';
  joinRoom = room;
  const preferRole = params.get('role') as Role | null;
  const preferCombat = params.get('skill') as AttackSkill | null;
  // Debug spawn pin (`spawn=x,y`): only DEBUG_ROLES servers honor it; used by
  // the screenshot bots to keep their camera positions deterministic.
  const spawnRaw = params.get('spawn');
  let preferSpawn: { x: number; y: number } | undefined;
  if (spawnRaw) {
    const [sx, sy] = spawnRaw.split(',').map(Number);
    if (Number.isFinite(sx) && Number.isFinite(sy)) preferSpawn = { x: sx, y: sy };
  }
  const resume = loadSession(room);
  net.connect(
    room,
    name,
    preferRole ?? undefined,
    preferCombat ?? undefined,
    resume ?? undefined,
    preferSpawn,
  );
}

/** Create = join a freshly generated code; the server seats the first joiner
 * as host, so no extra round-trip is needed. */
function createRoom(): void {
  roomInput.value = randomRoomCode();
  join();
}

joinBtn.addEventListener('click', join);
createBtn.addEventListener('click', createRoom);
roomInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.repeat && !joinBtn.disabled) join();
});
nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.repeat && !joinBtn.disabled) join();
});
startBtn.addEventListener('click', () => net.send({ type: 'start' }));
leaveBtn.addEventListener('click', () => net.send({ type: 'leave' }));
inviteBtn.addEventListener('click', async () => {
  const room = net.latest?.room;
  if (!room) return;
  const url = new URL(location.href);
  // Invite links prefill the room (and the saved nickname on load); the invitee
  // confirms/sets their name and clicks join — no auto-generated identity.
  url.search = `?room=${encodeURIComponent(room)}`;
  url.hash = '';
  const link = url.toString();
  if (await copyText(link)) {
    toast('邀请链接已复制，好友打开后填名即可进房');
  } else {
    window.prompt('自动复制失败，请手动复制邀请链接：', link);
  }
});
againBtn.addEventListener('click', () => net.send({ type: 'start' }));
lobbyBtn.addEventListener('click', () => net.send({ type: 'toLobby' }));
skillBtn.addEventListener('click', () => game.useSkill('escape'));
attackSkillBtn.addEventListener('click', () => game.useSkill('attack'));
seekerSkillBtn.addEventListener('click', () => game.useSkill('escape'));
captureBtn.addEventListener('click', () => game.action());

// Help page (player-facing guide): header button opens it; Esc / backdrop /
// close buttons dismiss it. While open, game keys are blocked (see Game).
renderHelp($('helpContent'));
function setHelp(open: boolean): void {
  helpOverlay.classList.toggle('hidden', !open);
  game.setInputBlocked(open);
}
helpBtn.addEventListener('click', () => setHelp(true));
$<HTMLButtonElement>('helpCloseBtn').addEventListener('click', () => setHelp(false));
$<HTMLButtonElement>('helpOkBtn').addEventListener('click', () => setHelp(false));
helpOverlay.addEventListener('click', (e) => {
  if (e.target === helpOverlay) setHelp(false);
});
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !helpOverlay.classList.contains('hidden')) setHelp(false);
});

// URL-driven auto join is for the screenshot bots (they pass a name). Invite
// links carry only the room: the join card opens with the saved nickname
// prefilled so the invitee sets their name manually before joining.
nameInput.value = params.get('name') ?? loadName();
roomInput.value = params.get('room') ?? '1';
if (params.get('auto') === '1' && params.get('name')) join();

if (params.get('test') === '1') {
  window.__test = {
    teleport: (x, y) => game.teleport(x, y),
    nearestFloor: (x, y) => game.nearestFloor(x, y),
    action: () => game.action(),
    skill: () => game.useSkill('escape'),
    attackSkill: () => game.useSkill('attack'),
    drop: (minRetryDelayMs) => net.debugDrop(minRetryDelayMs),
    debugEnd: (result) => net.send({ type: 'debug_end', result }),
    debugSkill: (skill) => net.send({ type: 'debug_skill', skill }),
    los: (ax, ay, bx, by) => hasLineOfSight({ x: ax, y: ay }, { x: bx, y: by }),
    start: () => net.send({ type: 'start' }),
    toLobby: () => net.send({ type: 'toLobby' }),
    state: () => ({
      playerId: net.playerId,
      room: net.room,
      online: net.online,
      epoch: net.epoch,
      hostId: net.latest?.hostId,
      phase: net.latest?.round.phase,
      roundId: net.latest?.round.roundId,
      me: net.me(),
      players: net.latest?.players,
      captureTargetId: game.captureTargetId,
      bondTargetId: game.bondTargetId,
      flashTarget: game.flashTarget,
      vel: { x: game.vel.x, y: game.vel.y },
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
let lastHostId: string | null = null;

function updateHud(): void {
  const snap = net.latest;
  const me = net.me();
  if (!snap || !me) return;

  // Host transfer (previous host left / was removed): announce the new host.
  if (snap.hostId !== lastHostId) {
    if (lastHostId && snap.hostId) toast(`「${nameOf(snap.hostId)}」成为新房主`);
    lastHostId = snap.hostId;
  }

  const phase = snap.round.phase;
  joinOverlay.classList.toggle('hidden', true);
  lobbyOverlay.classList.toggle('hidden', phase !== 'lobby');
  endedOverlay.classList.toggle('hidden', phase !== 'ended');
  hud.classList.toggle('hidden', phase === 'lobby');

  $('roomLabel').textContent = `房间 ${snap.room}`;
  $('lobbyRoom').textContent = `· ${snap.room}`;

  if (phase === 'lobby') {
    const iAmHost = snap.hostId === me.id;
    // Only the host may open a round (server rejects member start requests).
    startBtn.disabled = !iAmHost;
    startBtn.textContent = iAmHost ? '开始游戏' : '等待房主开始…';
    const sig =
      snap.players.map((p) => `${p.id}:${p.name}:${p.connected}`).join('|') + `#${snap.hostId}`;
    if (sig !== lastPlayerSig) {
      lastPlayerSig = sig;
      playerList.innerHTML = '';
      for (const p of snap.players) {
        const li = document.createElement('li');
        li.className =
          'flex items-center gap-2 border border-gray-200 rounded-xl px-3 py-2 text-sm';
        const name = document.createElement('span');
        name.className = 'font-medium truncate';
        name.textContent = p.name;
        li.appendChild(name);
        if (p.id === me.id || !p.connected) {
          const suffix = document.createElement('span');
          suffix.className = 'text-xs text-gray-400 shrink-0';
          suffix.textContent =
            (p.id === me.id ? '（你）' : '') + (!p.connected ? '（掉线）' : '');
          li.appendChild(suffix);
        }
        if (p.id === snap.hostId) {
          const hostBadge = document.createElement('span');
          hostBadge.className =
            'text-[11px] font-medium bg-black text-white rounded-full px-2 py-0.5 shrink-0';
          hostBadge.textContent = '房主';
          li.appendChild(hostBadge);
        }
        if (iAmHost && p.id !== me.id) {
          const kick = document.createElement('button');
          kick.className =
            'ml-auto text-xs text-gray-500 border border-gray-200 rounded-lg px-2.5 py-1 hover:text-red-600 hover:border-red-300 transition-colors cursor-pointer shrink-0';
          kick.textContent = '踢出';
          kick.dataset.kickId = p.id;
          kick.addEventListener('click', () => net.send({ type: 'kick', targetId: p.id }));
          li.appendChild(kick);
        }
        playerList.appendChild(li);
      }
    }
    return;
  }

  const badge = $('roleBadge');
  const badgeDef = attackDefFor(me.role, me.attackSkill);
  badge.textContent = badgeDef
    ? `${me.role === 'seeker' ? '追击者' : '逃跑者'} · ${badgeDef.name}`
    : me.role === 'seeker'
      ? '追击者'
      : '逃跑者';
  badge.classList.toggle('badge-seeker', me.role === 'seeker');
  badge.classList.toggle('badge-hider', me.role === 'hider');

  const serverNow = net.serverNow();

  // Debuff indicators: seeker blind/slow, hider nightfall/dominion. The
  // nightfall badge flips to the dark style while the darkness window runs.
  const seekerAttack = activeSeekerAttack(snap.players, serverNow);
  const debuff = $('debuffBadge');
  const blinded = me.role === 'seeker' && me.blindUntil > serverNow;
  const slowed = me.role === 'seeker' && me.slowUntil > serverNow;
  const nightfall = me.role === 'hider' && seekerAttack === 'nightfall';
  const frozen = me.role === 'hider' && seekerAttack === 'dominion';
  debuff.classList.toggle('hidden', !blinded && !slowed && !nightfall && !frozen);
  debuff.classList.toggle('badge-nightfall', nightfall);
  debuff.textContent = [
    blinded ? '被致盲' : '',
    slowed ? '被减速' : '',
    nightfall ? '黑夜降临' : '',
    frozen ? '被禁锢' : '',
  ]
    .filter(Boolean)
    .join(' · ');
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

  // Start countdown: big number while movement is locked, with a card below
  // introducing THIS player's skills: hiders see 无痕 (O, always) plus their
  // drawn combat skill (I); seekers see 众神之父赐我视野 (O), their drawn
  // attack skill (I) and 捕捉 (P, always).
  const locked = phase === 'playing' && serverNow < snap.round.startsAt;
  const countdown = $('countdown');
  countdown.classList.toggle('hidden', !locked);
  if (locked) {
    countdown.firstElementChild!.textContent = String(
      Math.ceil((snap.round.startsAt - serverNow) / 1000),
    );
    const card = $('countdownSkill');
    const cardKey = `${me.role}:${me.attackSkill ?? ''}`;
    if (card.dataset.key !== cardKey) {
      card.dataset.key = cardKey;
      card.replaceChildren();
      const attackDef = attackDefFor(me.role, me.attackSkill);
      const rows: { slot: string; name: string; summary: string; cooldownMs: number | null; note: string }[] =
        me.role === 'seeker'
          ? [
              { slot: FUNCTION_KEYS.escape.label, name: SEEKER_SKILL.name, summary: SEEKER_SKILL.summary, cooldownMs: SEEKER_SKILL.cooldownMs, note: '' },
              ...(attackDef
                ? [{ slot: FUNCTION_KEYS.attack.label, name: attackDef.name, summary: attackDef.summary, cooldownMs: attackDef.cooldownMs, note: '（本局随机）' }]
                : []),
              { slot: FUNCTION_KEYS.special.label, name: CAPTURE_INFO.name, summary: CAPTURE_INFO.summary, cooldownMs: null, note: '（常驻）' },
            ]
          : [
              { slot: FUNCTION_KEYS.escape.label, name: NOTRAIL_SKILL.name, summary: NOTRAIL_SKILL.summary, cooldownMs: NOTRAIL_SKILL.cooldownMs, note: '（常驻）' },
              ...(attackDef
                ? [{ slot: FUNCTION_KEYS.attack.label, name: attackDef.name, summary: attackDef.summary, cooldownMs: attackDef.cooldownMs, note: '（本局随机）' }]
                : []),
            ];
      for (const row of rows) {
        const wrap = document.createElement('div');
        wrap.className = 'text-left';
        const title = document.createElement('div');
        title.className = 'font-semibold text-base mb-0.5';
        title.textContent = `${row.slot} · ${row.name}${row.note}`;
        const body = document.createElement('p');
        body.className = 'text-sm text-gray-600 leading-relaxed';
        body.textContent =
          `${row.summary}。` + (row.cooldownMs != null ? `冷却 ${row.cooldownMs / 1000}s。` : '');
        wrap.append(title, body);
        card.appendChild(wrap);
      }
    }
  }

  // Action buttons: seekers get their drawn attack skill (I) + 众神之父赐我视野
  // (O) + capture (P); hiders get their drawn combat skill (I) + 无痕 (O).
  const active = me.skillUntil > serverNow;
  const cd = Math.max(0, me.skillReadyAt - serverNow);
  const unlocked = serverNow >= snap.round.startsAt;
  skillBtn.classList.toggle('hidden', me.role !== 'hider');
  seekerSkillBtn.classList.toggle('hidden', me.role !== 'seeker');
  captureBtn.classList.toggle('hidden', me.role !== 'seeker');
  attackSkillBtn.classList.toggle('hidden', false);
  if (me.role === 'seeker') {
    const lit = !!game.captureTargetId && phase === 'playing' && !me.captured;
    captureBtn.disabled = !lit;
    captureBtn.classList.toggle('capture-lit', lit);
    seekerSkillBtn.disabled = !unlocked || active || cd > 0 || me.captured || phase !== 'playing';
    seekerSkillBtn.classList.toggle('skill-active', active);
    seekerSkillBtn.classList.toggle('skill-ready', !active && cd === 0 && unlocked && !me.captured);
    seekerSkillBtn.childNodes[0].textContent = active
      ? '视野全开中…'
      : cd > 0
        ? `冷却 ${Math.ceil(cd / 1000)}s`
        : SEEKER_SKILL.name;
  } else {
    // O: 无痕, always available. Not disabled while active: the shimmer state
    // must stay fully visible; pressing during the window is a server no-op.
    skillBtn.disabled = (!active && cd > 0) || me.captured || phase !== 'playing' || !unlocked;
    skillBtn.classList.toggle('skill-active', active);
    skillBtn.classList.toggle('skill-ready', !active && cd === 0 && !me.captured);
    skillBtn.childNodes[0].textContent = active
      ? '无痕中…'
      : cd > 0
        ? `冷却 ${Math.ceil(cd / 1000)}s`
        : '无痕技能';
  }
  // I: the drawn attack skill, for EITHER role.
  const def = attackDefFor(me.role, me.attackSkill);
  const aActive = me.attackUntil > serverNow;
  const aCd = Math.max(0, me.attackReadyAt - serverNow);
  // Bond only lights up with a teammate inside the range (cannot whiff).
  const bondReady = !def?.needsTeammate || !!game.bondTargetId;
  attackSkillBtn.disabled =
    (!aActive && aCd > 0) || me.captured || phase !== 'playing' || !unlocked || !bondReady || !def;
  attackSkillBtn.classList.toggle('skill-active', aActive);
  attackSkillBtn.classList.toggle(
    'skill-ready',
    !aActive && aCd === 0 && !me.captured && bondReady && unlocked && phase === 'playing' && !!def,
  );
  attackSkillBtn.childNodes[0].textContent = aActive
    ? `${def?.name ?? '攻击技能'}中…`
    : aCd > 0
      ? `冷却 ${Math.ceil(aCd / 1000)}s`
      : (def?.name ?? '攻击技能');

  if (phase === 'ended') {
    const seekerWin = snap.round.result === 'seeker_win';
    $('resultTitle').textContent = seekerWin ? '追击者获胜！' : '逃跑者获胜！';
    const iWon = (me.role === 'seeker') === seekerWin;
    $('resultDetail').textContent = seekerWin
      ? `所有逃跑者都被抓住了。${iWon ? '你赢了！' : '再接再厉。'}`
      : `时间到，仍有逃跑者存活。${iWon ? '你赢了！' : '再接再厉。'}`;
    // 再来一局 sends the same host-only start message as the lobby button.
    const iAmHost = snap.hostId === me.id;
    againBtn.disabled = !iAmHost;
    againBtn.textContent = iAmHost ? '再来一局' : '等待房主开始下一局';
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
