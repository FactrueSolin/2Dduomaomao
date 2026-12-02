/**
 * Automated visual inspection: boots server + client, joins a seeker bot and
 * a hider bot into a private room, drives them through the key gameplay
 * moments (including every hider combat skill AND seeker attack skill via
 * DEBUG_ROLES hooks) and saves screenshots to ./screenshots for human review.
 *
 * Run: pnpm screenshots   (requires: pnpm exec playwright install chromium)
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { chromium } from 'playwright';

const OUT = 'screenshots';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = [];
let browser = null;

function boot(name, args, opts = {}) {
  const child = spawn(process.execPath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
    ...opts,
  });
  child.label = name;
  child.stderrTail = '';
  child.stdout.on('data', (d) => process.stdout.write(`[${name}] ${d}`));
  child.stderr.on('data', (d) => {
    process.stderr.write(`[${name}] ${d}`);
    // Keep the last few KB so readiness failures can quote why the child died.
    child.stderrTail = (child.stderrTail + d.toString()).slice(-4000);
  });
  children.push(child);
  return child;
}

// Readiness must prove the port belongs to OUR child, not a stray `pnpm dev`
// or another project: a dead child (EADDRINUSE, vite --strictPort) fails fast,
// and the server's /health must echo this run's HEALTH_NONCE.
async function waitForHttp(url, child, opts = {}) {
  const { nonce, timeoutMs = 30000 } = opts;
  const tail = () => (child.stderrTail ? `\nrecent stderr:\n${child.stderrTail}` : '');
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(
        `${child.label} exited (code ${child.exitCode}) before ${url} was ready${tail()}`,
      );
    }
    try {
      const res = await fetch(url);
      if (res.ok) {
        if (nonce === undefined) return;
        const body = await res.json();
        if (body.nonce === nonce) return;
      }
    } catch {}
    await sleep(300);
  }
  throw new Error(
    `timeout waiting for ${url}${nonce !== undefined ? ' with matching health nonce' : ''}${tail()}`,
  );
}

async function waitUntil(page, fn, what, timeoutMs = 15000, arg) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await page.evaluate(fn, arg)) return;
    await sleep(100);
  }
  throw new Error(`timeout: ${what}`);
}

async function teleport(page, x, y, settle = 250) {
  await page.evaluate(([px, py]) => window.__test.teleport(px, py), [x, y]);
  await sleep(settle);
}

async function shot(page, file) {
  await page.screenshot({ path: `${OUT}/${file}` });
  console.log(`saved ${OUT}/${file}`);
}

// 8080 is the default server port, but another local app (e.g. a torrent
// client's Web UI) may own it. Probe for a free port and pass it to BOTH the
// server (PORT) and the client (VITE_SERVER_PORT) so the suite runs regardless.
async function pickPort(start) {
  for (let port = start; port < start + 20; port++) {
    const free = await new Promise((resolve) => {
      const srv = createServer();
      srv.once('error', () => resolve(false));
      srv.once('listening', () => srv.close(() => resolve(true)));
      srv.listen(port);
    });
    if (free) return port;
  }
  throw new Error(`no free server port near ${start}`);
}

async function main() {
  await mkdir(OUT, { recursive: true });

  const nonce = randomUUID();
  const port = await pickPort(Number(process.env.PORT ?? 8080));
  console.log(`server port: ${port}`);
  const serverChild = boot('server', ['--import', 'tsx', 'server/src/main.ts'], {
    env: { ...process.env, DEBUG_ROLES: '1', PORT: String(port), HEALTH_NONCE: nonce },
  });
  const clientChild = boot('client', ['node_modules/vite/bin/vite.js', '--port', '5173', '--strictPort'], {
    cwd: 'client',
    env: { ...process.env, VITE_SERVER_PORT: String(port) },
  });
  await waitForHttp(`http://localhost:${port}/health`, serverChild, { nonce });
  await waitForHttp('http://localhost:5173/', clientChild);

  // Full-map debug render straight from the server.
  const mapRes = await fetch(`http://localhost:${port}/debug/map.png`);
  await writeFile(`${OUT}/00-map-debug.png`, Buffer.from(await mapRes.arrayBuffer()));
  console.log(`saved ${OUT}/00-map-debug.png`);

  // PLAYWRIGHT_CHANNEL=msedge uses the system Edge instead of a downloaded
  // Chromium — handy on slow networks.
  const channel = process.env.PLAYWRIGHT_CHANNEL;
  browser = await chromium.launch(channel ? { channel } : {});
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const base = 'http://localhost:5173/';
  // DEBUG_ROLES spawn pins (join.preferSpawn via `spawn=x,y`): the historical
  // fixed-spawn tiles, kept as deterministic camera positions for the visual
  // contract while live rounds draw their spawns randomly.
  const PIN_SEEKER = { x: 1410, y: 890 };
  const PIN_HIDER = { x: 190, y: 750 };
  const PIN_MATE = { x: 2570, y: 1010 };
  const seeker = await context.newPage();
  const hider = await context.newPage();
  await seeker.goto(`${base}?room=shot&name=追击者Bot&role=seeker&auto=1&test=1&spawn=${PIN_SEEKER.x},${PIN_SEEKER.y}`);
  await hider.goto(`${base}?room=shot&name=逃跑者Bot&role=hider&auto=1&test=1&spawn=${PIN_HIDER.x},${PIN_HIDER.y}`);

  const joined = () => !!window.__test && !!window.__test.state().playerId;
  await waitUntil(seeker, joined, 'seeker joined');
  await waitUntil(hider, joined, 'hider joined');

  // 13: out-of-game UI — lobby card (Actrue style) before the round starts.
  await sleep(300);
  await shot(seeker, '13-lobby.png');

  // 16: invite link — the host copies it; a fresh page opens the link with the
  // room prefilled (no auto-join), the invitee confirms their name and joins.
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: new URL(base).origin,
  });
  await seeker.click('#inviteBtn');
  const inviteUrl = await seeker.evaluate(() => navigator.clipboard.readText());
  if (!inviteUrl.includes('room=shot') || inviteUrl.includes('auto=1')) {
    throw new Error(`invite link must prefill room without auto-join: ${inviteUrl}`);
  }
  const joinVisible = () =>
    !document.getElementById('join').classList.contains('hidden');
  const invitee = await context.newPage();
  await invitee.goto(`${inviteUrl}&name=受邀Bot&test=1`);
  await waitUntil(invitee, joinVisible, 'invite link opens join card');
  const prefilled = await invitee.evaluate(() => document.getElementById('nameInput').value);
  if (prefilled !== '受邀Bot') throw new Error('invite link did not prefill the name field');
  await invitee.click('#joinBtn');
  await waitUntil(invitee, joined, 'invitee joined via link');
  await waitUntil(seeker, () => window.__test.state().players.length === 3, 'host sees invitee');
  const seekerId = await seeker.evaluate(() => window.__test.state().playerId);
  const inviteeSeat = await invitee.evaluate(() => window.__test.state());
  if (inviteeSeat.hostId !== seekerId || inviteeSeat.playerId === inviteeSeat.hostId) {
    throw new Error('invitee must join as a member, not host');
  }
  await sleep(300);
  await shot(seeker, '16-invite-lobby.png');

  // Member voluntary leave: the invitee exits to the join card, the seat frees,
  // then they rejoin — proving leave is self-service and reversible.
  await invitee.click('#leaveBtn');
  await waitUntil(invitee, joinVisible, 'invitee left to join card');
  await waitUntil(seeker, () => window.__test.state().players.length === 2, 'host sees leave');
  await invitee.click('#joinBtn');
  await waitUntil(seeker, () => window.__test.state().players.length === 3, 'invitee rejoined');

  // 17: host kicks the invitee — the seat frees at once and the kicked page
  // returns to the join card (rejoinable), NOT a permanent fatal block.
  const kickInvitee = async () => {
    const id = await seeker.evaluate(
      () => window.__test.state().players.find((p) => p.name === '受邀Bot').id,
    );
    await seeker.click(`[data-kick-id="${id}"]`);
    await waitUntil(seeker, () => window.__test.state().players.length === 2, 'invitee kicked');
  };
  await kickInvitee();
  await waitUntil(hider, () => window.__test.state().players.length === 2, 'member sees kick');
  await sleep(200);
  const memberKickBtns = await hider.evaluate(
    () => document.querySelectorAll('[data-kick-id]').length,
  );
  if (memberKickBtns !== 0) throw new Error('non-host must not see kick buttons');
  await waitUntil(invitee, joinVisible, 'kicked invitee back at join card');
  const kickToast = await invitee.evaluate(() => document.getElementById('toasts').textContent);
  if (!kickToast.includes('移出房间')) throw new Error('kicked toast missing reason');
  await shot(invitee, '17-kicked-overlay.png');
  // Rejoin after kick is allowed (not a ban); kick again to restore the 2-bot round.
  await invitee.click('#joinBtn');
  await waitUntil(seeker, () => window.__test.state().players.length === 3, 'kicked invitee rejoined');
  await kickInvitee();
  await invitee.close();

  // Only the host may start: a member's start request is rejected server-side
  // and the member's lobby button shows the disabled waiting state.
  await hider.evaluate(() => window.__test.start());
  await sleep(300);
  const memberLobby = await hider.evaluate(() => ({
    phase: window.__test.state().phase,
    startDisabled: document.getElementById('startBtn').disabled,
  }));
  if (memberLobby.phase !== 'lobby' || !memberLobby.startDisabled) {
    throw new Error('non-host must not be able to start the round');
  }

  await seeker.evaluate(() => window.__test.start());
  const playing = () => window.__test.state().phase === 'playing';
  await waitUntil(seeker, playing, 'round started (seeker)');
  await waitUntil(hider, playing, 'round started (hider)');
  await sleep(400);

  // 01: start countdown (5s) — movement must be locked server-side, and the
  // card below the number introduces each player's skills.
  await shot(seeker, '01-start-countdown.png');
  const opening = await seeker.evaluate(() => window.__test.state());
  const countdownLeft = opening.round.startsAt - opening.serverNow;
  if (countdownLeft < 4000 || countdownLeft > 5000) {
    throw new Error(`start countdown must be 5s (saw ${countdownLeft}ms left)`);
  }
  const seekerCard = await seeker.evaluate(
    () => document.getElementById('countdownSkill').textContent,
  );
  if (
    !seekerCard.includes('众神之父赐我视野') ||
    !seekerCard.includes('（本局随机）') ||
    !seekerCard.includes('捕捉')
  ) {
    throw new Error('seeker countdown card must introduce the vision skill, the drawn attack skill AND capture');
  }
  const hiderCard = await hider.evaluate(
    () => document.getElementById('countdownSkill').textContent,
  );
  if (!hiderCard.includes('无痕') || !hiderCard.includes('（本局随机）')) {
    throw new Error('hider countdown card must introduce no-trail AND the drawn combat skill');
  }
  const seekerSpawn = opening.players.find((p) => p.role === 'seeker');
  const hiderSpawn = opening.players.find((p) => p.role === 'hider');
  // The debug spawn pins must be honored server-side (preferSpawn).
  for (const [p, pin, label] of [
    [seekerSpawn, PIN_SEEKER, 'seeker'],
    [hiderSpawn, PIN_HIDER, 'hider'],
  ]) {
    if (Math.hypot(p.x - pin.x, p.y - pin.y) > 1) {
      throw new Error(`debug spawn pin not honored (${label})`);
    }
  }
  // Lock check teleports the SEEKER (seekers leave no trail, so no stub
  // appears in the hider's view); server must reject the position report.
  await teleport(seeker, seekerSpawn.x + 80, seekerSpawn.y, 250);
  const lockedState = await hider.evaluate(() => window.__test.state());
  const lockedSeeker = lockedState.players.find((p) => p.role === 'seeker');
  if (Math.abs(lockedSeeker.x - seekerSpawn.x) > 1) {
    throw new Error('start countdown did not lock movement');
  }
  const unlocked = () => {
    const s = window.__test.state();
    return s.phase === 'playing' && s.serverNow >= s.round.startsAt;
  };
  await waitUntil(seeker, unlocked, 'countdown over (seeker)');
  await waitUntil(hider, unlocked, 'countdown over (hider)');
  await teleport(seeker, seekerSpawn.x, seekerSpawn.y, 250);

  // 02-03: same-size viewports — hider without fog, seeker with fog.
  await shot(hider, '02-hider-view.png');
  await shot(seeker, '03-seeker-fog.png');

  // Choreography is spawn-driven and map-agnostic: waypoints snap to the
  // nearest walkable tile via the __test.nearestFloor hook.
  const snap = (page, x, y) =>
    page.evaluate(([px, py]) => window.__test.nearestFloor(px, py), [x, y]);

  // 3: hider walks a short path, leaving a trail (15s window). The 11s wait
  // proves the window: points older than the previous 10s rule must survive.
  let hp = { x: hiderSpawn.x, y: hiderSpawn.y };
  for (let i = 1; i <= 4; i++) {
    hp = await snap(hider, hiderSpawn.x + i * 60, hiderSpawn.y);
    await teleport(hider, hp.x, hp.y, 140);
  }
  await sleep(11000);
  const aged = await hider.evaluate(() => window.__test.state().trailOldestAgeMs);
  if (aged < 10500) throw new Error('15s trail window not honored (oldest point too young)');
  await shot(hider, '04-hider-trail.png');
  // Fresh segment so the fog trail in 05 stays bright despite the aged path.
  for (let i = 1; i <= 2; i++) {
    hp = await snap(hider, hp.x + 50, hp.y);
    await teleport(hider, hp.x, hp.y, 140);
  }

  // 4: seeker stands at a clear line of sight of the hider (no distance cap),
  // even far beyond the old vision radius, so the trail sits inside the fog
  // hole (wall-occluded spots would hide it).
  let sp = null;
  outer5: for (const d of [200, 140, 100, 60]) {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const cand = await snap(seeker, hp.x + Math.cos(ang) * d, hp.y + Math.sin(ang) * d);
      const dist = Math.hypot(cand.x - hp.x, cand.y - hp.y);
      if (dist <= 35 || dist > 350) continue;
      const los = await seeker.evaluate(
        ([ax, ay, bx, by]) => window.__test.los(ax, ay, bx, by),
        [cand.x, cand.y, hp.x, hp.y],
      );
      if (los) {
        sp = cand;
        break outer5;
      }
    }
  }
  if (!sp) throw new Error('no seeker spot with LOS to the hider trail');
  await teleport(seeker, sp.x, sp.y, 400);
  await shot(seeker, '05-seeker-trail-in-fog.png');

  // 5: hider activates the skill and keeps moving — no new trail points.
  await hider.evaluate(() => window.__test.skill());
  await waitUntil(
    hider,
    () => {
      const s = window.__test.state();
      return s.me && s.me.skillUntil > s.serverNow;
    },
    'skill active',
  );
  for (let i = 1; i <= 3; i++) {
    hp = await snap(hider, hp.x + 50, hp.y);
    await teleport(hider, hp.x, hp.y, 140);
  }
  await shot(hider, '06-hider-skill-no-trail.png');

  // 07: skill over, hider moves again — the resumed segment must NOT bridge
  // back to the pre-skill trail (the suppression gap stays a gap).
  await waitUntil(
    hider,
    () => {
      const s = window.__test.state();
      return s.me && s.serverNow >= s.me.skillUntil;
    },
    'hider skill over',
  );
  for (let i = 1; i <= 3; i++) {
    hp = await snap(hider, hp.x + 60, hp.y);
    await teleport(hider, hp.x, hp.y, 140);
  }
  await shot(hider, '07-hider-trail-gap.png');

  // 08-10: seeker 众神之父赐我视野 — animated camera zoom-OUT x3 (map appears
  // 3x smaller); fog stays wall-only (no distance cap, no vision circle).
  const seekerBtnText = await seeker.evaluate(
    () => document.getElementById('seekerSkillBtn').textContent,
  );
  if (!seekerBtnText.includes('众神之父赐我视野')) {
    throw new Error(`seeker skill button must use the new name: ${seekerBtnText}`);
  }
  await seeker.evaluate(() => window.__test.skill());
  await sleep(800); // hold phase: zoomed out, wall-only fog
  await shot(seeker, '08-seeker-skill-zoomout.png');
  await shot(hider, '09-hider-seeker-skill.png');
  await waitUntil(
    seeker,
    () => {
      const s = window.__test.state();
      return s.serverNow >= s.me.skillUntil + 150;
    },
    'zoom contracting',
  );
  await shot(seeker, '10-seeker-skill-zoomin.png');
  await waitUntil(
    seeker,
    () => {
      const s = window.__test.state();
      return s.serverNow >= s.me.skillUntil + 500;
    },
    'zoom restored',
  );

  // 10: seeker closes in — capture key lights up only when in range + LOS.
  let ready = false;
  outer: for (const d of [20, 15, 25, 10]) {
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2;
      const cand = await snap(
        seeker,
        hp.x + Math.cos(ang) * d,
        hp.y + Math.sin(ang) * d,
      );
      await teleport(seeker, cand.x, cand.y, 160);
      ready = await seeker.evaluate(() => !!window.__test.state().captureTargetId);
      if (ready) break outer;
    }
  }
  if (!ready) throw new Error('capture key never lit');
  const captureLabel = await seeker.evaluate(
    () => document.getElementById('captureBtn').textContent,
  );
  if (!captureLabel.includes('P')) throw new Error(`capture must be bound to P: ${captureLabel}`);
  await shot(seeker, '11-seeker-capture-ready.png');

  // 11: capture lands; with a single hider the round ends immediately.
  await seeker.evaluate(() => window.__test.action());
  const ended = () => window.__test.state().phase === 'ended';
  await waitUntil(seeker, ended, 'round ended (seeker)');
  await waitUntil(hider, ended, 'round ended (hider)');
  await sleep(300);
  await shot(seeker, '12-round-end-seeker-win.png');

  // 13: the other settlement card — hiders win on timeout (debug settle hook).
  await seeker.evaluate(() => window.__test.start());
  await waitUntil(seeker, playing, 'second round started');
  await waitUntil(hider, playing, 'second round started (hider)');
  await hider.evaluate(() => window.__test.debugEnd('hiders_win'));
  await waitUntil(seeker, ended, 'second round ended');
  await waitUntil(hider, ended, 'second round ended (hider)');
  await sleep(300);
  // The hider is not the host: 再来一局 must be the disabled waiting state.
  const memberAgainDisabled = await hider.evaluate(
    () => document.getElementById('againBtn').disabled,
  );
  if (!memberAgainDisabled) throw new Error('non-host must not be able to restart');
  await shot(hider, '14-round-end-hider-win.png');

  // 14: reconnect — drop the hider socket; the overlay shows, then auto-resume
  // keeps the same player id and position (server grace window).
  const before = await hider.evaluate(() => window.__test.state());
  // Hold the disconnected window ~2.5s so the seeker reliably observes the flag
  // and the overlay screenshot is stable; automatic reconnect still fires after.
  await hider.evaluate(() => window.__test.drop(2500));
  await sleep(200);
  await shot(hider, '15-reconnect-overlay.png');
  await waitUntil(
    seeker,
    () => {
      const h = window.__test.state().players.find((p) => p.role === 'hider');
      return !!h && !h.connected;
    },
    'hider marked disconnected',
  );
  // The pre-drop snapshot still says connected:true, so waiting on me.connected
  // alone would pass instantly against stale state. Require a FRESH welcome
  // (online + epoch bumped past the pre-drop epoch) before comparing snapshots.
  await waitUntil(
    hider,
    (beforeEpoch) => {
      const s = window.__test.state();
      return s.online && s.epoch > beforeEpoch && !!s.me && s.me.connected;
    },
    'hider auto-resumed',
    15000,
    before.epoch,
  );
  const after = await hider.evaluate(() => window.__test.state());
  if (after.playerId !== before.playerId) throw new Error('reconnect changed player id');
  if (Math.hypot(after.me.x - before.me.x, after.me.y - before.me.y) > 1) {
    throw new Error('reconnect did not preserve position');
  }

  // 21-31: hider combat skills (I slot). A teammate bot joins so bond has a
  // target; DEBUG_ROLES hooks force each skill deterministically.
  const teammate = await context.newPage();
  await teammate.goto(`${base}?room=shot&name=队友Bot&role=hider&auto=1&test=1&spawn=${PIN_MATE.x},${PIN_MATE.y}`);
  await waitUntil(teammate, joined, 'teammate joined');
  await waitUntil(seeker, () => window.__test.state().players.length === 3, 'host sees teammate');
  await seeker.evaluate(() => window.__test.start());
  await waitUntil(seeker, playing, 'third round started');
  await waitUntil(hider, playing, 'third round started (hider)');
  await waitUntil(teammate, playing, 'third round started (teammate)');
  await waitUntil(seeker, unlocked, 'third round unlocked');
  await waitUntil(hider, unlocked, 'third round unlocked (hider)');

  const setCombat = async (page, kind) => {
    await page.evaluate((k) => window.__test.debugSkill(k), kind);
    const start = Date.now();
    while (Date.now() - start < 15000) {
      const ok = await page.evaluate((k) => {
        const s = window.__test.state();
        return !!s.me && s.me.attackSkill === k && s.serverNow >= s.me.attackReadyAt;
      }, kind);
      if (ok) return;
      await sleep(100);
    }
    throw new Error(`combat skill ${kind} not ready`);
  };
  const seekerPos = async () => {
    const s = await seeker.evaluate(() => window.__test.state());
    const me = s.players.find((p) => p.id === s.playerId);
    return { x: me.x, y: me.y };
  };
  const spotInRange = async (page, target, maxDist) => {
    for (const d of [maxDist - 20, maxDist - 50, 80, 60]) {
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        const cand = await snap(page, target.x + Math.cos(ang) * d, target.y + Math.sin(ang) * d);
        const dist = Math.hypot(cand.x - target.x, cand.y - target.y);
        if (dist > maxDist || dist < 40) continue;
        const los = await page.evaluate(
          ([ax, ay, bx, by]) => window.__test.los(ax, ay, bx, by),
          [cand.x, cand.y, target.x, target.y],
        );
        if (los) return cand;
      }
    }
    throw new Error('no in-range LOS spot');
  };

  // 21-23: blind — range circle, the seeker's capture-only vision circle, and
  // the priority rule (eagle-eye cast while blinded must NOT widen vision).
  await setCombat(hider, 'blind');
  let sp2 = await seekerPos();
  let hp2 = await spotInRange(hider, sp2, 150);
  await teleport(hider, hp2.x, hp2.y, 300);
  await shot(hider, '21-hider-blind-range.png');
  await hider.evaluate(() => window.__test.attackSkill());
  await waitUntil(
    seeker,
    () => {
      const s = window.__test.state();
      return s.me.blindUntil > s.serverNow;
    },
    'seeker blinded',
  );
  await shot(seeker, '22-seeker-blinded.png');
  await seeker.evaluate(() => window.__test.skill()); // eagle-eye DURING blind
  await sleep(600);
  const both = await seeker.evaluate(() => {
    const s = window.__test.state();
    return { blind: s.me.blindUntil > s.serverNow, eagle: s.me.skillUntil > s.serverNow };
  });
  if (!both.blind || !both.eagle) throw new Error('blind-over-eagle needs both effects active');
  await shot(seeker, '23-seeker-blind-over-eagle.png');
  await waitUntil(
    seeker,
    () => {
      const s = window.__test.state();
      return s.serverNow >= s.me.blindUntil + 500;
    },
    'blind recovered',
  );

  // 24: haste — 3s speed window, button shows the active state.
  await setCombat(hider, 'haste');
  await hider.evaluate(() => window.__test.attackSkill());
  await waitUntil(
    hider,
    () => {
      const s = window.__test.state();
      return s.me.attackUntil > s.serverNow;
    },
    'haste active',
  );
  await shot(hider, '24-hider-haste.png');

  // 25-26: slow — range circle, then the seeker's slowed indicator.
  await setCombat(hider, 'slow');
  sp2 = await seekerPos();
  hp2 = await spotInRange(hider, sp2, 150);
  await teleport(hider, hp2.x, hp2.y, 300);
  await shot(hider, '25-hider-slow-range.png');
  await hider.evaluate(() => window.__test.attackSkill());
  await waitUntil(
    seeker,
    () => {
      const s = window.__test.state();
      return s.me.slowUntil > s.serverNow;
    },
    'seeker slowed',
  );
  await shot(seeker, '26-seeker-slowed.png');

  // 27-28: blink — gold landing dot, then the teleport itself. The landing
  // must match the preview (same pure function on client and server).
  await setCombat(hider, 'blink');
  const blinkSpot = await snap(hider, hp2.x + 80, hp2.y);
  await teleport(hider, blinkSpot.x, blinkSpot.y, 300);
  await waitUntil(hider, () => !!window.__test.state().flashTarget, 'blink landing preview');
  await shot(hider, '27-hider-blink-dot.png');
  const beforeBlink = await hider.evaluate(() => window.__test.state());
  await hider.evaluate(() => window.__test.attackSkill());
  const bx = beforeBlink.me.x;
  const by = beforeBlink.me.y;
  const blinkStart = Date.now();
  let blinked = false;
  while (Date.now() - blinkStart < 10000) {
    const s = await hider.evaluate(() => window.__test.state());
    if (Math.hypot(s.me.x - bx, s.me.y - by) > 20) {
      const previewErr = Math.hypot(s.me.x - beforeBlink.flashTarget.x, s.me.y - beforeBlink.flashTarget.y);
      if (previewErr > 10) throw new Error(`blink landing diverged from the gold dot by ${previewErr}px`);
      blinked = true;
      break;
    }
    await sleep(100);
  }
  if (!blinked) throw new Error('blink did not teleport');
  await shot(hider, '28-hider-blink-after.png');

  // 29-31: bond — dark without a teammate in range, lit with one, then the
  // teleport beside the teammate.
  await setCombat(hider, 'bond');
  const farDist = await hider.evaluate(() => {
    const s = window.__test.state();
    const mate = s.players.find((p) => p.role === 'hider' && p.id !== s.playerId);
    return Math.hypot(mate.x - s.me.x, mate.y - s.me.y);
  });
  if (farDist <= 210) throw new Error('bond fixture: teammate must start out of range');
  const bondDisabled = await hider.evaluate(
    () => document.getElementById('attackSkillBtn').disabled,
  );
  if (!bondDisabled) throw new Error('bond button must be disabled without a teammate in range');
  await shot(hider, '29-hider-bond-dark.png');
  const hiderNow = await hider.evaluate(() => {
    const s = window.__test.state();
    return { x: s.me.x, y: s.me.y };
  });
  let mateSpot = null;
  for (const d of [180, 150, 120]) {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const cand = await snap(teammate, hiderNow.x + Math.cos(ang) * d, hiderNow.y + Math.sin(ang) * d);
      if (Math.hypot(cand.x - hiderNow.x, cand.y - hiderNow.y) <= 210) {
        mateSpot = cand;
        break;
      }
    }
    if (mateSpot) break;
  }
  if (!mateSpot) throw new Error('no teammate spot inside bond range');
  await teleport(teammate, mateSpot.x, mateSpot.y, 300);
  await waitUntil(hider, () => !!window.__test.state().bondTargetId, 'bond lit with teammate');
  await shot(hider, '30-hider-bond-ready.png');
  await hider.evaluate(() => window.__test.attackSkill());
  const bondStart = Date.now();
  let bonded = false;
  while (Date.now() - bondStart < 10000) {
    const ok = await hider.evaluate(() => {
      const s = window.__test.state();
      const mate = s.players.find((p) => p.role === 'hider' && p.id !== s.playerId);
      return Math.hypot(s.me.x - mate.x, s.me.y - mate.y) <= 30;
    });
    if (ok) {
      bonded = true;
      break;
    }
    await sleep(100);
  }
  if (!bonded) throw new Error('bond did not teleport beside the teammate');
  await shot(hider, '31-hider-bond-after.png');
  await teammate.close();

  // 32-35: seeker attack skills (I slot). DEBUG_ROLES hooks force each skill
  // deterministically: 黑夜降临 doubles the seeker's speed and darkens every
  // hider to self + own trail; 君临天下 hard-freezes hiders for 2s.
  await setCombat(seeker, 'nightfall');
  const seekerBadge = await seeker.evaluate(
    () => document.getElementById('roleBadge').textContent,
  );
  if (!seekerBadge.includes('追击者 · 黑夜降临')) {
    throw new Error(`seeker badge must show role + drawn skill name: ${seekerBadge}`);
  }
  await seeker.evaluate(() => window.__test.attackSkill());
  await waitUntil(
    seeker,
    () => {
      const s = window.__test.state();
      return s.me.attackUntil > s.serverNow;
    },
    'nightfall active',
  );
  // Mid-ramp capture BEFORE the speed test eats the 400ms ramp: thin fog
  // fading out / deep fog fading in, entities semi-transparent.
  await sleep(100);
  await shot(hider, '36-hider-nightfall-ramp.png');
  const nightBtn = await seeker.evaluate(
    () => document.getElementById('attackSkillBtn').textContent,
  );
  if (!nightBtn.includes('黑夜降临中…')) {
    throw new Error(`nightfall button must show the active state: ${nightBtn}`);
  }
  await shot(seeker, '32-seeker-nightfall.png');
  // +100% speed: held movement must integrate well above the base top speed
  // (try each direction so a nearby wall cannot fake a failure).
  let nightSpeed = 0;
  for (const key of ['KeyD', 'KeyA', 'KeyW', 'KeyS']) {
    await seeker.keyboard.down(key);
    await sleep(350);
    const v = await seeker.evaluate(() => window.__test.state().vel);
    await seeker.keyboard.up(key);
    nightSpeed = Math.max(nightSpeed, Math.hypot(v.x, v.y));
    if (nightSpeed > 150) break;
  }
  if (nightSpeed <= 150) throw new Error('nightfall did not double the seeker speed');
  await waitUntil(
    hider,
    () => document.getElementById('debuffBadge').textContent.includes('黑夜降临'),
    'hider nightfall badge',
  );
  await sleep(100); // speed test already ran past the 400ms ramp: full darkness
  await shot(hider, '33-hider-nightfall.png');
  await waitUntil(
    seeker,
    () => {
      const s = window.__test.state();
      return s.serverNow >= s.me.attackUntil + 200;
    },
    'nightfall over',
  );

  await setCombat(seeker, 'dominion');
  await seeker.evaluate(() => window.__test.attackSkill());
  await waitUntil(
    seeker,
    () => {
      const s = window.__test.state();
      return s.me.attackUntil > s.serverNow;
    },
    'dominion active',
  );
  const domBtn = await seeker.evaluate(
    () => document.getElementById('attackSkillBtn').textContent,
  );
  if (!domBtn.includes('君临天下中…')) {
    throw new Error(`dominion button must show the active state: ${domBtn}`);
  }
  await shot(seeker, '34-seeker-dominion.png');
  await waitUntil(
    hider,
    () => document.getElementById('debuffBadge').textContent.includes('被禁锢'),
    'hider frozen badge',
  );
  const frozenPos = await hider.evaluate(() => {
    const s = window.__test.state();
    return { x: s.me.x, y: s.me.y };
  });
  await hider.keyboard.down('KeyD');
  await sleep(450);
  const frozen = await hider.evaluate(() => {
    const s = window.__test.state();
    return { x: s.me.x, y: s.me.y, vel: s.vel };
  });
  await shot(hider, '35-hider-dominion.png');
  await hider.keyboard.up('KeyD');
  if (
    Math.hypot(frozen.x - frozenPos.x, frozen.y - frozenPos.y) > 1 ||
    Math.hypot(frozen.vel.x, frozen.vel.y) > 0.01
  ) {
    throw new Error('dominion did not hard-freeze the hider');
  }
  await waitUntil(
    hider,
    () => {
      const s = window.__test.state();
      const sk = s.players.find((p) => p.role === 'seeker');
      return s.serverNow >= sk.attackUntil + 200;
    },
    'dominion over',
  );
  // Movement returns once the freeze window ends.
  let freed = false;
  for (const key of ['KeyD', 'KeyA', 'KeyW', 'KeyS']) {
    await hider.keyboard.down(key);
    await sleep(350);
    const v = await hider.evaluate(() => window.__test.state().vel);
    await hider.keyboard.up(key);
    if (Math.hypot(v.x, v.y) > 10) {
      freed = true;
      break;
    }
  }
  if (!freed) throw new Error('hider still frozen after dominion ended');

  // 18-19: create-room flow — the join card offers 创建房间 next to 加入房间;
  // clicking it generates a fresh code and seats the creator as host.
  const creator = await context.newPage();
  await creator.goto(`${base}?name=房主Bot&test=1`);
  await sleep(300);
  await shot(creator, '18-join-create.png');
  await creator.click('#createBtn');
  await waitUntil(creator, joined, 'creator joined');
  const created = await creator.evaluate(() => window.__test.state());
  if (created.room === 'shot' || !/^[a-z0-9]{6}$/.test(created.room)) {
    throw new Error(`create room did not generate a fresh code: ${created.room}`);
  }
  if (created.hostId !== created.playerId) throw new Error('creator must be host');
  await sleep(200);
  await shot(creator, '19-created-room.png');

  // 20: player-facing help page — the header opens it, Esc closes it, and it
  // documents every skill. A taller viewport captures the whole card in one
  // shot; the gameplay shots keep the shared 1280x800 baseline.
  const githubHref = await creator.evaluate(() => document.getElementById('githubLink').href);
  if (githubHref !== 'https://github.com/FactrueSolin/2Dduomaomao') {
    throw new Error(`header GitHub link points elsewhere: ${githubHref}`);
  }
  await creator.click('#helpBtn');
  await waitUntil(
    creator,
    () => !document.getElementById('help').classList.contains('hidden'),
    'help page opens',
  );
  const helpText = await creator.evaluate(
    () => document.getElementById('helpContent').textContent,
  );
  for (const word of ['无痕', '众神之父赐我视野', '黑夜降临', '君临天下', '致盲', '加速', '减速', '闪现', '命运共同体', '未命中']) {
    if (!helpText.includes(word)) {
      throw new Error(`help page must document ${word}`);
    }
  }
  await creator.setViewportSize({ width: 1280, height: 2300 });
  await sleep(200);
  await shot(creator, '20-help.png');
  await creator.setViewportSize({ width: 1280, height: 800 });
  await creator.keyboard.press('Escape');
  await waitUntil(
    creator,
    () => document.getElementById('help').classList.contains('hidden'),
    'help closes on Esc',
  );
  // Nickname persistence: the chosen name is stored and auto-fills a fresh
  // join card (same browser context) until the user edits it again.
  const savedName = await creator.evaluate(() => localStorage.getItem('hideseek.name'));
  if (savedName !== '房主Bot') throw new Error('nickname was not persisted to localStorage');
  const returnee = await context.newPage();
  await returnee.goto(`${base}?test=1`);
  await sleep(200);
  const autoName = await returnee.evaluate(() => document.getElementById('nameInput').value);
  if (autoName !== '房主Bot') throw new Error('saved nickname did not auto-fill the join card');
  await returnee.close();
  await creator.close();

  await browser.close();
  console.log('all screenshots done');
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    // Always close the browser so a failed assertion cannot hang the process.
    if (browser) await browser.close().catch(() => {});
    for (const child of children) child.kill();
  });
