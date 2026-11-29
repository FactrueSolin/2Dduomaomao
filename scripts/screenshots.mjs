/**
 * Automated visual inspection: boots server + client, joins a seeker bot and
 * a hider bot into a private room, drives them through the key gameplay
 * moments and saves screenshots to ./screenshots for human review.
 *
 * Run: pnpm screenshots   (requires: pnpm exec playwright install chromium)
 */
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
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
  child.stdout.on('data', (d) => process.stdout.write(`[${name}] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[${name}] ${d}`));
  children.push(child);
  return child;
}

async function waitForHttp(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await sleep(300);
  }
  throw new Error(`timeout waiting for ${url}`);
}

async function waitUntil(page, fn, what, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await page.evaluate(fn)) return;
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

async function main() {
  await mkdir(OUT, { recursive: true });

  boot('server', ['--import', 'tsx', 'server/src/main.ts'], {
    env: { ...process.env, DEBUG_ROLES: '1', PORT: '8080' },
  });
  boot('client', ['node_modules/vite/bin/vite.js', '--port', '5173', '--strictPort'], {
    cwd: 'client',
  });
  await waitForHttp('http://localhost:8080/health');
  await waitForHttp('http://localhost:5173/');

  // Full-map debug render straight from the server.
  const mapRes = await fetch('http://localhost:8080/debug/map.png');
  await writeFile(`${OUT}/00-map-debug.png`, Buffer.from(await mapRes.arrayBuffer()));
  console.log(`saved ${OUT}/00-map-debug.png`);

  // PLAYWRIGHT_CHANNEL=msedge uses the system Edge instead of a downloaded
  // Chromium — handy on slow networks.
  const channel = process.env.PLAYWRIGHT_CHANNEL;
  browser = await chromium.launch(channel ? { channel } : {});
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const base = 'http://localhost:5173/';
  const seeker = await context.newPage();
  const hider = await context.newPage();
  await seeker.goto(`${base}?room=shot&name=追击者Bot&role=seeker&auto=1&test=1`);
  await hider.goto(`${base}?room=shot&name=逃跑者Bot&role=hider&auto=1&test=1`);

  const joined = () => !!window.__test && !!window.__test.state().playerId;
  await waitUntil(seeker, joined, 'seeker joined');
  await waitUntil(hider, joined, 'hider joined');

  // 13: out-of-game UI — lobby card (Actrue style) before the round starts.
  await sleep(300);
  await shot(seeker, '13-lobby.png');

  await seeker.evaluate(() => window.__test.start());
  const playing = () => window.__test.state().phase === 'playing';
  await waitUntil(seeker, playing, 'round started (seeker)');
  await waitUntil(hider, playing, 'round started (hider)');
  await sleep(400);

  // 01: start countdown — movement must be locked server-side.
  await shot(seeker, '01-start-countdown.png');
  const opening = await seeker.evaluate(() => window.__test.state());
  const seekerSpawn = opening.players.find((p) => p.role === 'seeker');
  const hiderSpawn = opening.players.find((p) => p.role === 'hider');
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

  // 08-10: seeker eagle-eye — animated camera zoom-OUT x3 (map appears 3x
  // smaller); fog stays wall-only (no distance cap, no vision circle).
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
  await waitUntil(
    hider,
    () => {
      const s = window.__test.state();
      return !!s.me && s.me.connected;
    },
    'hider auto-resumed',
  );
  const after = await hider.evaluate(() => window.__test.state());
  if (after.playerId !== before.playerId) throw new Error('reconnect changed player id');
  if (Math.hypot(after.me.x - before.me.x, after.me.y - before.me.y) > 1) {
    throw new Error('reconnect did not preserve position');
  }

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
