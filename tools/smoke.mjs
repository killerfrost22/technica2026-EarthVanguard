// Smoke suite (ARCHITECTURE 6.12). Build first (python3 tools/build.py --no-publish), then run node tools/smoke.mjs
// (tools/smoke.sh does both under WSL).
// Every mission in SL.missions.ids(), solo and co-op, with autopilot=2&god=1&mute=1&seed=7, fast-forwarded in
// chunks of SL.debug.sim while the real-time loop is held (SL.debug.hold). Asserts per run: no console errors or
// exceptions, bounded entity counts, finite player positions, the director reaching the boss, the boss defeated
// within 240 s of sim time after it appears, and mission completion. Screenshots go to shots/smoke/
// (<mission>_<mode>_10s, _60s, _boss, _results). Prints a table; exits 1 when anything failed.
// The in-page suite (?test=smoke, window.__TEST__) runs first unless --no-suite. Then the controls checks (unless
// --no-controls) drive the real-time game with real key, touch and gamepad input: the touch Pause button in a mission,
// Echo and Puff's Ocean (and Echo's clear of its title and exit), gamepad A and co-op Enter on Resume not dropping a
// bomb but still bombing in play, the touch buttons gone in the fly-out and Puff's memory, and the page's inline icon.
//
// Options: --page dist/earthvanguard.html  --only m1,s2  --modes solo,coop  --chunk 2 (sim seconds per eval)
//          --max 900 (sim seconds allowed to reach the boss)  --boss-time 240  --no-suite  --no-controls  --no-shots
//          --limits enemies=150,ebullets=1000  --gpu default|swiftshader  --size 720x1280
import { launch } from './cdp.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf('--' + name); return i >= 0 && argv[i + 1] != null ? argv[i + 1] : def; };
const flag = (name) => argv.includes('--' + name);

const PAGE = opt('page', 'dist/earthvanguard.html').split('?')[0];
const ONLY = opt('only', '').split(',').map((s) => s.trim()).filter(Boolean);
const MODES = opt('modes', 'solo,coop').split(',').map((s) => s.trim()).filter((m) => m === 'solo' || m === 'coop');
const CHUNK = Math.max(0.5, Number(opt('chunk', '2')) || 2);
const MAX_TO_BOSS = Number(opt('max', '900')) || 900;
const BOSS_TIME = Number(opt('boss-time', '240')) || 240;
const SHOTS = !flag('no-shots');
const OUT = 'shots/smoke';
const [W, H] = opt('size', '720x1280').split('x').map(Number);
const LIMITS = { enemies: 150, ebullets: 1000, pbullets: 500, particles: 2500, pickups: 250, pods: 30, hazards: 8 };
for (const kv of opt('limits', '').split(',').filter(Boolean)) {
  const [k, v] = kv.split('=');
  if (k in LIMITS && Number(v) > 0) LIMITS[k] = Number(v);
}

const baseUrl = pathToFileURL(resolve(PAGE)).href;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isBad = (l) => l.level === 'exception' || l.level === 'error' || l.level === 'log-error';

const b = await launch({ width: W, height: H, gpu: opt('gpu', 'default'), uncapped: flag('uncapped') });

async function load(query) {
  await b.goto(baseUrl + '?' + query);
  for (let i = 0; i < 100; i++) {
    let ok = false;
    try { ok = await b.eval('!!(window.SL && SL.booted && SL.game && SL.game.state !== "boot")'); } catch {}
    if (ok) return true;
    await sleep(100);
  }
  return false;
}

async function shot(name) {
  if (!SHOTS) return null;
  await sleep(120);
  const p = resolve(OUT, name + '.png');
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, await b.screenshot());
  return OUT + '/' + name + '.png';
}

function newErrors(from) {
  return b.logs.slice(from).filter(isBad).map((l) => l.text + (l.url ? ' @' + l.url + ':' + l.line : ''));
}

// ---------------------------------------------------------------- in-page suite
const rows = [];
let failed = false;

if (!flag('no-suite')) {
  const from = b.logs.length;
  const row = { mission: '(in-page suite)', mode: '-', status: 'FAIL', notes: [] };
  if (await load('test=smoke&mute=1&seed=7')) {
    let rep = null;
    for (let i = 0; i < 1800 && !rep; i++) {
      try { rep = await b.eval('window.__TEST__ ? JSON.stringify(window.__TEST__) : null'); } catch {}
      if (!rep) await sleep(100);
    }
    if (rep) {
      const r = JSON.parse(rep);
      row.result = r.passed + '/' + r.total;
      row.sim = (r.ms / 1000).toFixed(1) + 's real';
      for (const t of r.results) if (!t.ok) row.notes.push(t.name + ': ' + t.note);
      if (!r.failed) row.status = 'PASS';
    } else row.notes.push('window.__TEST__ never appeared');
  } else row.notes.push('page did not boot');
  const errs = newErrors(from);
  row.errors = errs.length;
  if (errs.length) { row.status = 'FAIL'; row.notes.push(...errs.slice(0, 5)); }
  if (row.status !== 'PASS') failed = true;
  rows.push(row);
}

// ---------------------------------------------------------------- controls (real input, real-time loop)
async function waitFor(expr, ms = 5000) {
  for (let i = 0; i < ms / 50; i++) {
    try { if (await b.eval(expr)) return true; } catch {}
    await sleep(50);
  }
  return false;
}
/** Centre and size of the first visible element matching sel, or null. */
async function visibleRect(sel) {
  return b.eval(`(() => {
    const e = Array.from(document.querySelectorAll(${JSON.stringify(sel)})).find((n) => !n.closest('[hidden]') && n.getClientRects().length);
    if (!e) return null;
    const r = e.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height };
  })()`);
}
async function tap(x, y) {
  await b.touch('touchStart', x, y);
  await sleep(60);
  await b.touch('touchEnd');
}
/** Taps the middle of the screen (the game now counts touch as the last device), then taps the Pause button. */
async function touchPause(sel) {
  await tap(W / 2, H * 0.6);
  let r = null;
  for (let i = 0; i < 100 && !r; i++) { r = await visibleRect(sel); if (!r) await sleep(50); }
  if (!r) return 'Pause button never showed after a tap';
  if (r.w < 44 || r.h < 44) return 'Pause button is ' + Math.round(r.w) + 'x' + Math.round(r.h) + ' px (under 44)';
  await tap(r.x, r.y);
  return r;
}
// gamepad: a fake standard pad that pollPads() reads every frame
const PAD_JS = `(() => {
  const pad = { id: 'smoke pad', index: 0, connected: true, mapping: 'standard', axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
  navigator.getGamepads = () => [pad, null, null, null];
  window.__padSet = (i, on) => { pad.buttons[i] = { pressed: on, value: on ? 1 : 0 }; };
})()`;
/** Holds pad button i until expr is true (pads are sampled once a frame, and SwiftShader frames can be slow). */
async function padPress(i, expr) {
  await b.eval(`__padSet(${i}, true)`);
  const ok = await waitFor(expr, 8000);
  await b.eval(`__padSet(${i}, false)`);
  return ok;
}
const bombs = () => b.eval('JSON.stringify(SL.world.players.map((p) => p.bombs))');
// a bomb only goes off once the jets are flying (not during the launch), so the checks wait for that first
const flying = () => waitFor('SL.world.players.length && SL.world.players.every((p) => p.control && !p.outro && p.alive)', 15000);
/** Lets the real-time loop run for `s` seconds of its clock (at least 8 frames by default). */
async function someFrames(s = 0.25) {
  const t = await b.eval('SL.time.real');
  return waitFor('SL.time.real > ' + (t + s), 15000);
}
/** Waits until player i's bomb count drops by one (a bomb went off), then returns the counts after a few frames. */
async function bombDrop(i, before) {
  await waitFor(`SL.world.players[${i}].bombs < ${JSON.parse(before)[i]}`, 8000);
  await someFrames();
  return bombs();
}
/** The mission's own touch buttons that are on screen now (not Echo's or Puff's Pause). */
const missionTouchButtons = () => b.eval(`JSON.stringify(Array.from(document.querySelectorAll('.sl-touch .sl-touch-btn'))
  .filter((e) => !e.closest('[hidden]') && e.getClientRects().length).map((e) => e.getAttribute('aria-label')))`);

const CONTROLS = [
  ['page icon', 'mute=1', async () => {
    const href = await b.eval('(document.querySelector(\'link[rel~="icon"]\') || {}).href || ""');
    // an icon inside the page: otherwise every visit to earthvanguard.us/play/ asks for a /favicon.ico that is not there
    return href.startsWith('data:image/') ? '' : 'no inline icon (href "' + href.slice(0, 40) + '")';
  }],
  ['touch pause: mission', 'mission=m1&mute=1&seed=7&god=1', async () => {
    const r = await touchPause('.sl-touch-btn--pause');
    if (typeof r === 'string') return r;
    if (!(await waitFor('SL.game.paused && SL.ui.current === "pause"'))) return 'tapping Pause did not pause the mission';
    // while paused the same button resumes, and its name says so
    const name = await b.eval('document.querySelector(".sl-touch .sl-touch-btn--pause").getAttribute("aria-label")');
    if (name !== 'Resume') return 'while paused the button is named "' + name + '", not "Resume"';
    await tap(r.x, r.y);
    if (!(await waitFor('!SL.game.paused && !SL.ui.current'))) return 'tapping Pause again did not resume';
    // a click with no pointer (screen readers, Voice Control) pauses too
    await b.eval('document.querySelector(".sl-touch .sl-touch-btn--pause").click()');
    return (await waitFor('SL.game.paused && SL.ui.current === "pause"')) ? '' : 'an assistive click (element.click()) did not pause';
  }],
  ['touch pause: Echo', 'screen=echo&echo=play&sector=0&mute=1', async () => {
    const r = await touchPause('.sl-echo .sl-touch-pause');
    if (typeof r === 'string') return r;
    return (await waitFor('SL.echo.state === "paused"')) ? '' : 'tapping Pause did not pause Echo (state ' + (await b.eval('SL.echo.state')) + ')';
  }],
  // A small phone (320 x 568, where the 44 px minimum makes the button largest against the floor), Extra-large text,
  // the floor with the longest name, the player standing below the exit: the Pause button must cover neither the floor
  // title nor the exit hatch (a tap meant for the hatch would pause).
  ['Echo pause: clear of title and exit', 'screen=echo&echo=play&sector=2&mute=1', async () => {
    const ts = await b.eval('SL.save.settings.textScale');
    await b.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 568, deviceScaleFactor: 1, mobile: false });
    await b.eval('SL.save.settings.textScale = 1.5; SL.bus.emit("settingsChanged", { key: "textScale" })');
    try {
      await someFrames();
      await tap(160, 340);
      await b.eval(`(() => {
        const R = SL.echo.run;
        R.grid.forEach((row, y) => { const x = Array.from(row).indexOf('X'); if (x >= 0) { R.px = (x + 0.5) * 64; R.py = (y + 2.5) * 64; } });
        // record where the floor title ("B1 · ...") is drawn, in CSS px
        const fill = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function (str, x, y, mw) {
          if (/^B\\d · /.test(str) && this.canvas.isConnected) {
            const m = this.measureText(str), t = this.getTransform(), r = this.canvas.getBoundingClientRect();
            const sx = r.width / this.canvas.width, sy = r.height / this.canvas.height;
            const at = (px, py) => [r.left + (t.a * px + t.c * py + t.e) * sx, r.top + (t.b * px + t.d * py + t.f) * sy];
            const a = at(x - m.actualBoundingBoxLeft, y - m.actualBoundingBoxAscent), z = at(x + m.actualBoundingBoxRight, y + m.actualBoundingBoxDescent);
            window.__floorTitle = { text: str, box: [a[0], a[1], z[0], z[1]] };
          }
          return fill.call(this, str, x, y, mw);
        };
      })()`);
      await someFrames(1.5); // the camera eases onto her
      const g = JSON.parse(await b.eval(`JSON.stringify((() => {
        const R = SL.echo.run, c = document.querySelector('.sl-echo canvas').getBoundingClientRect();
        const btn = document.querySelector('.sl-echo .sl-touch-pause');
        if (btn.hidden || SL.echo.state !== 'play') return { err: 'Pause button hidden or not playing (' + SL.echo.state + ')' };
        const p = btn.getBoundingClientRect(), sx = c.width / SL.render.vw, sy = c.height / SL.render.vh;
        let ex = -1, ey = -1;
        R.grid.forEach((row, y) => { const x = Array.from(row).indexOf('X'); if (x >= 0) { ex = x; ey = y; } });
        const hx = c.left + ((ex + 0.5) * 64 - Math.round(R.cam.x)) * sx, hy = c.top + ((ey + 0.5) * 64 - Math.round(R.cam.y)) * sy;
        const f = window.__floorTitle || { text: '', box: [0, 0, 0, 0] };
        return { pause: [p.left, p.top, p.right, p.bottom], hatch: [hx - 32 * sx, hy - 32 * sy, hx + 32 * sx, hy + 32 * sy], title: f.box, text: f.text };
      })())`));
      if (g.err) return g.err;
      const hit = (a, z) => a[0] < z[2] && z[0] < a[2] && a[1] < z[3] && z[1] < a[3];
      const px = (a) => a.map(Math.round).join(',');
      if (!g.text) return 'the floor title was never drawn';
      const bad = [];
      if (hit(g.pause, g.title)) bad.push('the floor title "' + g.text + '" [' + px(g.title) + ']');
      if (hit(g.pause, g.hatch)) bad.push('the exit hatch [' + px(g.hatch) + ']');
      return bad.length ? 'Pause [' + px(g.pause) + '] covers ' + bad.join(' and ') : '';
    } finally {
      await b.eval('SL.save.settings.textScale = ' + JSON.stringify(ts) + '; SL.bus.emit("settingsChanged", { key: "textScale" })');
      await b.send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });
    }
  }],
  ['touch pause: Puff', 'save=mid&screen=puff&puff=play&mute=1', async () => {
    const r = await touchPause('.sl-puff .sl-touch-pause');
    if (typeof r === 'string') return r;
    return (await waitFor('SL.puff.state === "paused"')) ? '' : 'tapping Pause did not pause Puff\'s Ocean (state ' + (await b.eval('SL.puff.state')) + ')';
  }],
  ['gamepad: A on Resume', 'mission=m1&mute=1&seed=7&god=1', async () => {
    await b.eval(PAD_JS);
    if (!(await flying())) return 'the jet never took control';
    const before = await bombs();
    if (!(await padPress(9, 'SL.game.paused && document.activeElement && document.activeElement.textContent === "Resume"'))) return 'Start did not open the pause menu on Resume';
    if (!(await padPress(0, '!SL.game.paused'))) return 'A did not resume';
    await someFrames();
    const after = await bombs();
    if (after !== before) return 'resuming with A dropped a bomb (bombs ' + before + ' -> ' + after + ')';
    // and A in play still drops exactly one bomb
    await padPress(0, `SL.world.players[0].bombs < ${JSON.parse(after)[0]}`);
    const fired = await bombDrop(0, after);
    return JSON.parse(fired)[0] === JSON.parse(after)[0] - 1 ? '' : 'A in play: bombs ' + after + ' -> ' + fired + ' (expected one fewer)';
  }],
  ['keyboard: co-op Enter on Resume', 'mission=m1&mute=1&seed=7&god=1&coop=1', async () => {
    if (!(await flying())) return 'the jets never took control';
    const before = await bombs();
    await b.key('Escape');
    if (!(await waitFor('SL.game.paused && document.activeElement && document.activeElement.textContent === "Resume"'))) return 'Escape did not open the pause menu on Resume';
    await b.key('Enter');
    if (!(await waitFor('!SL.game.paused'))) return 'Enter did not resume';
    await someFrames();
    const after = await bombs();
    if (after !== before) return 'resuming with Enter dropped player 2\'s bomb (bombs ' + before + ' -> ' + after + ')';
    // and Enter in play still drops exactly one of player 2's bombs (and none of player 1's)
    await b.key('Enter');
    const fired = await bombDrop(1, after);
    const [a1, a2] = JSON.parse(after), [f1, f2] = JSON.parse(fired);
    return f1 === a1 && f2 === a2 - 1 ? '' : 'Enter in play: bombs ' + after + ' -> ' + fired + ' (expected player 2 one fewer)';
  }],
  // In the fly-out after the boss the jets fly themselves: the touch buttons go away (Pause would do nothing there).
  ['touch: buttons during the fly-out', 'mission=test&mute=1&seed=7&god=1&autopilot=1&hold=1', async () => {
    await tap(W / 2, H * 0.6);
    await someFrames();
    if ((await missionTouchButtons()) === '[]') return 'the touch buttons never showed in play';
    for (let t = 0; t < 600 && !(await b.eval('!!SL.game.outro')); t += 0.5) await b.eval('SL.debug.sim(0.5)');
    if (!(await b.eval('!!SL.game.outro'))) return 'the mission never reached its fly-out';
    await b.eval('SL.debug.hold = false');
    await tap(W / 2, H * 0.6);
    await someFrames();
    const shown = await missionTouchButtons();
    return shown === '[]' ? '' : 'touch buttons ' + shown + ' are on screen during the fly-out';
  }],
  // Puff's memory (Mission 1's black hole) pauses the mission for the story and runs Puff's Ocean over it with its own
  // Pause; the mission's PAUSE / SKILL / BOMB must stay hidden there, or a tap on them pauses or bombs underneath.
  ['touch: buttons during Puff\'s memory', 'mute=1&seed=7&god=1', async () => {
    // started the way Start does (a ?mission= link starts before Puff's bubble is wired in), held for fast-forward
    await b.eval('SL.game.startMission("m1", { coop: false }); SL.debug.hold = true');
    await tap(W / 2, H * 0.6);
    // fast-forward to the black hole (fast-forward skips the memory itself), then let the real-time loop open it
    for (let t = 0; t < 120 && (await b.eval('SL.puffStory.state')) === 'aboard'; t += 0.5) await b.eval('SL.debug.sim(0.5)');
    // The memory opens 0.6 game seconds after the hole swallows Puff, partly in slow motion, and the loop counts at
    // most 1/30 s of game time per frame, so on a software renderer at a few frames a second it takes far longer in
    // real time than on a GPU: allow 2 minutes, and report how much game time went by if it still doesn't open.
    const t0 = await b.eval('SL.time.t');
    await b.eval('SL.debug.hold = false');
    if (!(await waitFor('SL.ui.current === "puff" && SL.game.pauseReason === "story"', 120000))) {
      const gameS = ((await b.eval('SL.time.t')) - t0).toFixed(1);
      return 'Puff\'s memory never opened in 120 s (' + gameS + ' s of game time; ' + (await b.eval('JSON.stringify({ ps: SL.puffStory.state, ui: SL.ui.current, reason: SL.game.pauseReason, game: SL.game.state })')) + ')';
    }
    await tap(W / 2, H * 0.6);
    await someFrames();
    const shown = await missionTouchButtons();
    return shown === '[]' ? '' : 'mission touch buttons ' + shown + ' are on screen during Puff\'s memory';
  }],
];

if (!flag('no-controls')) {
  await b.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  for (const [name, query, run] of CONTROLS) {
    const from = b.logs.length;
    const row = { mission: 'controls', mode: name, status: 'FAIL', notes: [] };
    rows.push(row);
    if (!(await load(query))) row.notes.push('page did not boot');
    else {
      let problem;
      try { problem = await run(); } catch (e) { problem = 'threw: ' + e.message; }
      if (problem) row.notes.push(problem);
    }
    const errs = newErrors(from);
    row.errors = errs.length;
    row.notes.push(...errs.slice(0, 5));
    row.status = row.notes.length ? 'FAIL' : 'PASS';
    if (row.status !== 'PASS') failed = true;
  }
  await b.send('Emulation.setTouchEmulationEnabled', { enabled: false });
}

// ---------------------------------------------------------------- missions
let ids = [];
if (await load('mute=1')) ids = JSON.parse(await b.eval('JSON.stringify(SL.missions.ids())'));
if (ONLY.length) ids = ids.filter((id) => ONLY.includes(id));
if (!ids.length) { console.log('No missions to run (SL.missions.ids() was empty or --only matched nothing).'); failed = true; }

for (const id of ids) {
  for (const mode of MODES) {
    const tag = id + '_' + mode;
    const row = { mission: id, mode, status: 'FAIL', notes: [], shots: [] };
    rows.push(row);
    const from = b.logs.length;
    // hold=1: the real-time loop never advances the mission, so runs are deterministic (only sim steps it)
    const query = 'mission=' + encodeURIComponent(id) + '&autopilot=2&god=1&mute=1&seed=7&hold=1' + (mode === 'coop' ? '&coop=1' : '');
    if (!(await load(query))) { row.notes.push('page did not boot'); failed = true; continue; }
    const st0 = JSON.parse(await b.eval('JSON.stringify(SL.debug.state())'));
    if (st0.state !== 'mission') { row.notes.push('mission did not start (state ' + st0.state + ')'); failed = true; continue; }
    if (mode === 'coop' && st0.players.length !== 2) row.notes.push('co-op started with ' + st0.players.length + ' players');
    await b.eval('SL.debug.hold = true');

    const max = { enemies: 0, ebullets: 0, pbullets: 0, particles: 0, pickups: 0, pods: 0, hazards: 0 };
    let t = 0, bossAt = null, fightStart = null, fightId = '', st = st0, shot10 = false, shot60 = false, shotBoss = false;
    let badPos = null, stopped = '';
    const fights = [];
    while (true) {
      try {
        st = JSON.parse(await b.eval('JSON.stringify(SL.debug.sim(' + CHUNK + '))'));
      } catch (e) { stopped = 'sim threw: ' + e.message; break; }
      t += CHUNK;
      for (const k in max) if (st[k] > max[k]) max[k] = st[k];
      for (const p of st.players) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < -400 || p.x > 1120 || (p.y > 1700 && !st.outro)) badPos = badPos || ('player at ' + p.x + ',' + p.y + ' at ' + t + 's');
      }
      // every boss fight (a mission may hold several boss events) must end within BOSS_TIME
      if (st.boss && fightStart == null) { fightStart = t; fightId = st.boss.id; if (bossAt == null) bossAt = t; }
      if (!st.boss && fightStart != null) { fights.push({ id: fightId, s: t - fightStart }); fightStart = null; }
      if (!shot10 && t >= 10) { shot10 = true; row.shots.push(await shot(tag + '_10s')); }
      if (!shot60 && t >= 60) { shot60 = true; row.shots.push(await shot(tag + '_60s')); }
      if (!shotBoss && fightStart != null && st.boss && !st.boss.dying && t >= fightStart + 8) { shotBoss = true; row.shots.push(await shot(tag + '_boss')); }
      if (st.result) break;
      if (st.state !== 'mission') { stopped = 'left the mission (state ' + st.state + ')'; break; }
      if (bossAt == null && t >= MAX_TO_BOSS) { stopped = 'director did not reach a boss within ' + MAX_TO_BOSS + ' s'; break; }
      if (fightStart != null && t - fightStart > BOSS_TIME) { stopped = 'boss "' + fightId + '" not defeated within ' + BOSS_TIME + ' s'; break; }
      if (t >= MAX_TO_BOSS + BOSS_TIME * 2) { stopped = 'no result after ' + t + ' s of sim time'; break; }
    }
    if (st.result) { await sleep(250); row.shots.push(await shot(tag + '_results')); }

    row.sim = t.toFixed(0) + 's';
    row.bossAt = bossAt != null ? bossAt.toFixed(0) + 's' : '-';
    row.fight = fights.length ? fights.map((f) => f.s.toFixed(0) + 's').join('+') : '-';
    row.result = st.result ? (st.result.success ? 'complete ' + st.result.rank : 'failed') : '-';
    row.score = st.result ? st.result.score : st.score;
    row.max = max;
    const errs = newErrors(from);
    row.errors = errs.length;
    const problems = [];
    if (stopped) problems.push(stopped);
    if (!bossAt) problems.push('boss never appeared');
    if (!st.result || !st.result.success) problems.push('mission not completed');
    for (const k in LIMITS) if (max[k] > LIMITS[k]) problems.push(k + ' peaked at ' + max[k] + ' (limit ' + LIMITS[k] + ')');
    if (badPos) problems.push(badPos);
    problems.push(...errs.slice(0, 5));
    if (errs.length > 5) problems.push('... ' + (errs.length - 5) + ' more console errors');
    row.notes.push(...problems);
    row.status = problems.length || row.notes.some((n) => n.startsWith('co-op')) ? 'FAIL' : 'PASS';
    if (row.status !== 'PASS') failed = true;
  }
}

await b.close();

// ---------------------------------------------------------------- table
const head = ['mission', 'mode', 'status', 'result', 'sim', 'boss at', 'fight', 'score', 'peak en/eb/pb/fx', 'errors'];
const body = rows.map((r) => [
  r.mission, r.mode, r.status, r.result || '-', r.sim || '-', r.bossAt || '-', r.fight || '-',
  r.score != null ? String(r.score) : '-',
  r.max ? [r.max.enemies, r.max.ebullets, r.max.pbullets, r.max.particles].join('/') : '-',
  String(r.errors != null ? r.errors : '-'),
]);
const widths = head.map((h, i) => Math.max(h.length, ...body.map((row) => row[i].length)));
const line = (cells) => '| ' + cells.map((c, i) => c.padEnd(widths[i])).join(' | ') + ' |';
console.log('');
console.log(line(head));
console.log('|' + widths.map((w) => '-'.repeat(w + 2)).join('|') + '|');
for (const row of body) console.log(line(row));
console.log('');
for (const r of rows) {
  if (r.notes.length) {
    console.log(r.mission + (r.mode !== '-' ? ' [' + r.mode + ']' : '') + ':');
    for (const n of r.notes) console.log('  - ' + n);
  }
}
const shots = rows.flatMap((r) => r.shots || []).filter(Boolean);
if (shots.length) console.log('Screenshots: ' + shots.length + ' in ' + OUT + '/');
console.log(failed ? 'SMOKE: FAIL' : 'SMOKE: PASS');
process.exit(failed ? 1 : 0);
