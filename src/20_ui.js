/* STUB: replaced by ui
   20_ui.js provides: SL.ui = { show(id, params), hide(), current, toast(text), update(realDt) }, screens title
   (Start, 2 Players, Missions once a second mission is open), missions (mission select), pause, results and failed via SL.screens.define(id, {build(root, params), onShow, onHide,
   onInput(menu)}), and SL.hud = { draw(ctx), banner(text, {sub, color, duration}), touchButtons(show) }: hull and
   shield bars, lives, bombs, weapon, score, multiplier, credits, boss bar with phase marks, banners (also for
   bus 'bossWarning' and 'hazardWarning'), and DOM PAUSE / SKILL / BOMB touch buttons. SL.ui.pauseButton() makes
   another touch Pause button for screens that run their own game (Echo, Puff's Ocean); it presses Escape's 'pause'.
   The HUD lays itself out in SL.render.vw x vh (720x1280 portrait, 1280x720 landscape) divided by the Text size
   setting (settings.textScale, also the CSS --ts factor), so bigger text scales the whole HUD.
   21_game.js calls SL.ui.update(realDt) every frame; it dispatches onInput(menu) to the current screen and
   moves focus between buttons with the arrows / D-pad (a gamepad A press clicks the focused button). */
(function (SL) {
  'use strict';

  const U = SL.util, C = SL.color;
  const W = SL.W;
  const TAU = Math.PI * 2;

  // ------------------------------------------------------------------ DOM helpers
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function button(text, cls, onClick) {
    const b = el('button', 'sl-btn' + (cls ? ' ' + cls : ''), text);
    b.type = 'button';
    b.addEventListener('click', () => {
      if (SL.audio && SL.audio.sfx) SL.audio.sfx('ui_confirm');
      onClick();
    });
    return b;
  }
  const TEXT_SIZES = [[1.15, 'Normal'], [1.3, 'Large'], [1.5, 'Extra large']];
  function textScale() {
    const v = SL.save && SL.save.settings && +SL.save.settings.textScale;
    return v > 0 ? v : 1.15;
  }
  function applyTextScale() {
    document.documentElement.style.setProperty('--ts', String(textScale()));
  }
  function textSizeButton() {
    const name = () => (TEXT_SIZES.find((t) => t[0] === textScale()) || TEXT_SIZES[0])[1];
    const b = button('Text size: ' + name(), 'sl-btn--ghost sl-ui-title__text', () => {
      const i = TEXT_SIZES.findIndex((t) => t[0] === textScale());
      SL.save.setSetting('textScale', TEXT_SIZES[(i + 1) % TEXT_SIZES.length][0]);
      b.textContent = 'Text size: ' + name();
    });
    return b;
  }

  /** Where Start and 2 Players go: the next mission to clear (19_progress.js). */
  function firstMission() {
    return SL.progress.nextMission() || SL.missions.ids()[0];
  }

  let uiEl = null, cur = null, toastEl = null, toastTimer = 0;
  let touchEl = null, bombBtn = null, pauseBtn = null;

  const UI = SL.ui = {
    current: null,

    show(id, params) {
      const def = SL.screens.get(id);
      if (!def || !uiEl) return null;
      UI.hide();
      const root = el('div', 'sl-screen sl-ui-screen sl-ui-' + id);
      root.dataset.screen = id;
      let made = null;
      try { made = def.build ? def.build(root, params || {}) : null; } catch (err) { console.error('[SL.ui] screen "' + id + '" build threw:', err); }
      if (made && made !== root && !root.contains(made)) root.appendChild(made);
      uiEl.appendChild(root);
      cur = { id, def, root, params: params || {} };
      UI.current = id;
      if (def.onShow) { try { def.onShow(root, params || {}); } catch (err) { console.error('[SL.ui] screen "' + id + '" onShow threw:', err); } }
      const first = root.querySelector('button:not([disabled])');
      if (first && SL.input.lastDevice !== 'touch') first.focus({ preventScroll: true });
      SL.bus.emit('screenShow', { id });
      return root;
    },

    hide() {
      if (!cur) return;
      const c = cur;
      cur = null;
      UI.current = null;
      if (c.def.onHide) { try { c.def.onHide(c.root); } catch (err) { console.error('[SL.ui] screen "' + c.id + '" onHide threw:', err); } }
      c.root.remove();
      SL.bus.emit('screenHide', { id: c.id });
    },

    toast(text) {
      if (!toastEl) return;
      toastEl.textContent = String(text);
      toastEl.classList.add('is-on');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => toastEl.classList.remove('is-on'), 2200);
    },

    update() {
      const m = SL.input.menu;
      // not during a story scene (Puff's memory runs its own screen and Pause over the paused mission) or the fly-out
      if (SL.game.state === 'mission' && SL.input.lastDevice === 'touch' && touchEl && touchEl.hidden && !SL.game.outro &&
        SL.game.pauseReason !== 'story') HUD.touchButtons(true);
      if (pauseBtn) {
        // while the pause menu is up the same button resumes, so it says so
        const resume = SL.game.paused && (SL.game.pauseReason === 'pause' || SL.game.pauseReason === 'blur');
        if (pauseBtn.classList.contains('is-resume') !== resume) {
          pauseBtn.classList.toggle('is-resume', resume);
          pauseBtn.setAttribute('aria-label', resume ? 'Resume' : 'Pause');
        }
      }
      if (bombBtn) {
        const p = SL.world.players[0];
        const n = p && !p.display ? p.bombs : 0;
        if (bombBtn.dataset.n !== String(n)) { bombBtn.dataset.n = String(n); bombBtn.querySelector('span').textContent = n; }
      }
      if (!cur || !m.any) return;
      if (cur.def.onInput) {
        let handled = false;
        try { handled = !!cur.def.onInput(m, cur.root); } catch (err) { console.error('[SL.ui] screen "' + cur.id + '" onInput threw:', err); }
        if (handled) return;
      }
      const btns = Array.from(cur.root.querySelectorAll('button:not([disabled])'));
      if (!btns.length) return;
      const i = btns.indexOf(document.activeElement);
      const step = m.down || m.right ? 1 : m.up || m.left ? -1 : 0;
      if (step) {
        const next = btns[(i < 0 ? 0 : i + step + btns.length) % btns.length];
        next.focus({ preventScroll: true });
        next.scrollIntoView({ block: 'nearest' });
        if (SL.audio && SL.audio.sfx) SL.audio.sfx('ui_move');
      } else if (m.confirm && SL.input.lastDevice === 'gamepad') {
        (btns[i] || btns[0]).click();
        // A is also the bomb button: the press that chose Resume, Retry or a mission must not drop a bomb as play starts
        for (const p of SL.input.players) p.bomb = false;
      }
    },

    /** A touch Pause button: the same press as Escape, P or Start. Its owner shows and hides it. */
    pauseButton() {
      return touchButton('Pause', 'pause', el('i', 'sl-touch-btn__bars'));
    },
  };

  // ------------------------------------------------------------------ screens
  SL.screens.define('title', {
    build(root) {
      root.classList.add('sl-ui-title');
      const head = el('div', 'sl-ui-title__head');
      head.append(el('div', 'sl-label', 'XF-9 Starlance · Deep Patrol'), el('h1', 'sl-title', 'Earth Vanguard'),
        el('p', 'sl-ui-title__tag', 'Laser dogfights, giant dreadnoughts, black holes and the crews you pull out of them.'));
      const btns = el('div', 'sl-stack sl-ui-title__btns');
      btns.append(
        button('Start', 'sl-btn--primary', () => (SL.cutscenes ? SL.cutscenes.start() : SL.game.startMission(firstMission(), { coop: false }))),
        button('2 Players', '', () => SL.game.startMission(firstMission(), { coop: true })));
      // once a second mission is open, any open mission can be replayed
      if (SL.progress.mainMissions().filter((id) => SL.progress.missionUnlocked(id)).length > 1) {
        btns.appendChild(button('Missions', '', () => UI.show('missions')));
      }
      if (SL.puff && SL.puff.titleButton) btns.appendChild(SL.puff.titleButton());
      if (SL.echo && SL.echo.titleButton) btns.appendChild(SL.echo.titleButton());
      btns.appendChild(textSizeButton());
      const hint = el('p', 'sl-ui-title__hint', 'Move: WASD or arrows · drag on touch · auto-fire · Bomb: X · Pause: Esc');
      root.append(head, btns, hint);
    },
    onShow(root) {
      // keep the idle jet in the gap above the buttons as the layout changes (text size, fonts, window size, turning
      // the phone); a frame later, once the renderer has resized
      const place = () => requestAnimationFrame(() => {
        if (!root.isConnected) return;
        fitTitle(root);
        placeTitleJet(root);
      });
      place();
      const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(place) : null;
      if (ro) ro.observe(root.querySelector('.sl-ui-title__head'));
      window.addEventListener('resize', place);
      // the screen slides in (sl-ui-in), so measure again where it comes to rest
      root.addEventListener('animationend', place);
      const offOrient = SL.bus.on('orient', place);
      root.unplace = () => {
        if (ro) ro.disconnect();
        window.removeEventListener('resize', place);
        root.removeEventListener('animationend', place);
        offOrient();
      };
    },
    onHide(root) {
      if (root.unplace) root.unplace();
      // a jet parked off screen (placeTitleJet) comes back for the screens behind the title (Missions)
      const m = SL.game && SL.game.menuScene;
      if (m && m.y < 0) m.y = SL.H * 0.5;
    },
  });
  /** Portrait title: when one column of buttons would push the hint into the bottom margin (small phones, larger
      text, the Missions button), the buttons go to two columns (.is-tight). Decided for the largest text size and its
      label, so cycling Text size never moves the buttons from under the finger. Measured on the one-column layout in
      the same frame, so it never flickers between the two. */
  function fitTitle(root) {
    root.classList.remove('is-tight');
    if (SL.render && SL.render.land) return;
    const hint = root.querySelector('.sl-ui-title__hint'), text = root.querySelector('.sl-ui-title__text');
    if (!hint || !text) return;
    const big = TEXT_SIZES[TEXT_SIZES.length - 1], label = text.textContent;
    root.style.setProperty('--f', 'calc(var(--u) * ' + big[0] + ')');
    text.textContent = 'Text size: ' + big[1];
    const box = root.getBoundingClientRect();
    const tight = hint.getBoundingClientRect().bottom > box.bottom - parseFloat(getComputedStyle(root).paddingBottom) / 2;
    root.style.removeProperty('--f');
    text.textContent = label;
    if (tight) root.classList.add('is-tight');
  }
  /** Portrait title: the attract-scene jet flies in the gap between the tagline and the buttons rather than behind them,
      or above the title when larger text closes that gap. With room in neither, it waits off screen. */
  function placeTitleJet(root) {
    const m = SL.game && SL.game.menuScene, R = SL.render;
    if (!m || !m.player || !R || R.land || !R.toLogical) return;
    const head = root.querySelector('.sl-ui-title__head'), tag = root.querySelector('.sl-ui-title__tag');
    const btns = root.querySelector('.sl-ui-title__btns');
    if (!head || !tag || !btns) return;
    const need = 120 * (R.cssH || SL.H) / SL.H; // the jet and its plume (100) plus its idle bob (±10), in CSS px
    const a = tag.getBoundingClientRect().bottom, b = btns.getBoundingClientRect().top;
    const top = R.top || 0, h0 = head.getBoundingClientRect().top;
    const y = b - a >= need ? (a + b) / 2 : h0 - top >= need ? (top + h0) / 2 : null;
    m.y = y != null ? R.toLogical(0, y).y : -SL.H;
  }

  // Mission select: every main mission in order, locked ones disabled until the one before is cleared.
  SL.screens.define('missions', {
    build(root) {
      const panel = el('div', 'sl-panel sl-ui-panel');
      panel.append(el('div', 'sl-label', 'Campaign'), el('h2', 'sl-title sl-title--md', 'Missions'));
      const list = el('div', 'sl-stack');
      SL.progress.mainMissions().forEach((id, i) => {
        const def = SL.missions.get(id), rec = SL.save.mission(id), open = SL.progress.missionUnlocked(id);
        // numbered by campaign order, so a mission keeps its number while one before it is still unbuilt
        const label = (def.order || i + 1) + '. ' + (open ? def.name : 'Locked') + (rec.done && rec.rank ? '  ·  ' + rec.rank : '');
        const b = button(label, id === SL.progress.nextMission() ? 'sl-btn--primary' : '', () => SL.game.startMission(id, { coop: false }));
        b.disabled = !open;
        if (open && def.location) b.title = def.location;
        list.appendChild(b);
      });
      list.appendChild(button('Back', 'sl-btn--ghost', () => UI.show('title')));
      panel.appendChild(list);
      root.appendChild(panel);
    },
    onInput(m) {
      if (!m.back) return false;
      UI.show('title');
      return true;
    },
  });

  SL.screens.define('pause', {
    build(root, params) {
      const panel = el('div', 'sl-panel sl-ui-panel');
      panel.append(el('div', 'sl-label', params.reason === 'blur' ? 'Paused while away' : 'Flight paused'), el('h2', 'sl-title sl-title--md', 'Paused'));
      const btns = el('div', 'sl-stack');
      btns.append(
        button('Resume', 'sl-btn--primary', () => SL.game.resume()),
        button('Restart', '', () => SL.game.retry(false)),
        button('Quit to menu', 'sl-btn--ghost', () => SL.game.quitMission()));
      panel.appendChild(btns);
      root.appendChild(panel);
    },
  });

  function statRows(r) {
    const dl = el('dl', 'sl-ui-stats');
    const add = (k, v) => { dl.append(el('dt', '', k), el('dd', 'sl-num', v)); };
    add('Score', U.fmtInt(r.score));
    add('Credits', U.fmtInt(r.creditsKept) + (r.success ? '' : ' (50%)'));
    add('Kills', r.kills + ' / ' + r.enemiesSpawned);
    add('Rescued', String(r.rescued));
    add('Hits taken', String(r.hitsTaken));
    add('Time', U.fmtTime(r.time));
    if (r.timeBonus) add('Boss time bonus', U.fmtInt(r.timeBonus));
    return dl;
  }

  SL.screens.define('results', {
    build(root, params) {
      const r = params.result || SL.debug.sampleResult(true);
      const panel = el('div', 'sl-panel sl-ui-panel sl-ui-complete');
      const top = el('div', 'sl-ui-results__top');
      const name = el('div', 'sl-ui-results__name');
      name.append(el('div', 'sl-label', 'Mission complete'), el('h2', 'sl-title sl-title--md', r.name || r.missionId));
      top.append(name, el('div', 'sl-ui-rank sl-ui-rank--' + (r.rank || 'D'), r.rank || '-'));

      // Score is the headline number; everything else sits in a compact grid of small tiles.
      const score = el('div', 'sl-ui-results__score');
      const scoreHead = el('div', 'sl-ui-results__score-head');
      scoreHead.appendChild(el('span', 'sl-label', 'Score'));
      if (r.newBest) scoreHead.appendChild(el('span', 'sl-ui-best', 'New best'));
      score.append(scoreHead, el('div', 'sl-ui-results__score-val sl-num', U.fmtInt(r.score)));

      const grid = el('dl', 'sl-ui-results__grid');
      const tile = (k, v, of) => {
        const d = el('div', 'sl-ui-results__tile');
        const dd = el('dd', 'sl-num', v);
        if (of) dd.appendChild(el('small', '', of)); // "/236" smaller, so big counts still fit the tile
        d.append(el('dt', '', k), dd);
        grid.appendChild(d);
      };
      tile('Credits', U.fmtInt(r.creditsKept));
      tile('Kills', String(r.kills), '/' + r.enemiesSpawned);
      tile('Rescued', String(r.rescued));
      tile('Hits', String(r.hitsTaken));
      tile('Time', U.fmtTime(r.time));
      if (r.timeBonus) tile('Bonus', U.fmtInt(r.timeBonus));

      panel.append(top, score, grid);
      const btns = el('div', 'sl-row');
      btns.append(button('Continue', 'sl-btn--primary sl-btn--small', () => SL.game.toMenu()), button('Retry', 'sl-btn--small', () => SL.game.retry(false)));
      panel.appendChild(btns);
      root.appendChild(panel);
    },
  });

  SL.screens.define('failed', {
    build(root, params) {
      const r = params.result || SL.debug.sampleResult(false);
      const panel = el('div', 'sl-panel sl-panel--danger sl-ui-panel');
      panel.append(el('div', 'sl-label', r.name || r.missionId), el('h2', 'sl-title sl-title--md sl-title--danger', 'Mission failed'), statRows(r));
      const btns = el('div', 'sl-stack');
      if (params.checkpoint) btns.appendChild(button('Retry from checkpoint', 'sl-btn--primary', () => SL.game.retry(true)));
      btns.append(button('Restart mission', params.checkpoint ? '' : 'sl-btn--primary', () => SL.game.retry(false)), button('Back to menu', 'sl-btn--ghost', () => SL.game.toMenu()));
      panel.appendChild(btns);
      root.appendChild(panel);
    },
  });

  // ------------------------------------------------------------------ HUD (canvas, logical 720 x 1280)
  let VW = W, VH = SL.H; // HUD layout size for this frame (screen logical size / text scale)
  const banners = [];
  let banner = null;
  const gradCache = new Map();
  const boss = { shown: 0, hp: 1 };
  const textCache = { score: -1, scoreStr: '0', credits: -1, creditsStr: '0' };

  function grad(ctx, key, x0, y0, x1, y1, stops) {
    let g = gradCache.get(key);
    if (g) return g;
    g = ctx.createLinearGradient(x0, y0, x1, y1);
    for (const [t, c] of stops) g.addColorStop(t, c);
    gradCache.set(key, g);
    return g;
  }
  function rrect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, Math.max(0, w), h, Math.min(r, h / 2, Math.max(0, w) / 2));
    else ctx.rect(x, y, Math.max(0, w), h);
  }
  function bar(ctx, key, x, y, w, h, k, c1, c2) {
    ctx.fillStyle = 'rgba(4,8,18,0.78)';
    rrect(ctx, x - 3, y - 3, w + 6, h + 6, (h + 6) / 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(160,210,255,0.22)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    if (k <= 0) return;
    ctx.fillStyle = grad(ctx, key, x, y, x + w, y, [[0, c1], [1, c2]]);
    rrect(ctx, x, y, w * k, h, h / 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.3)';
    rrect(ctx, x + 2, y + 1.5, Math.max(0, w * k - 4), h * 0.32, h * 0.16);
    ctx.fill();
  }
  function text(ctx, str, x, y, font, color, align) {
    ctx.font = font;
    ctx.textAlign = align || 'left';
    ctx.lineWidth = 4;
    ctx.strokeStyle = 'rgba(2,4,10,0.6)';
    ctx.strokeText(str, x, y);
    ctx.fillStyle = color;
    ctx.fillText(str, x, y);
  }

  function drawPlayerPanel(ctx, p, y) {
    const pal = p.palette;
    const k = p.maxHull > 0 ? U.clamp(p.hull / p.maxHull, 0, 1) : 0;
    const low = k <= 0.3 && p.alive;
    const pulse = low ? 0.5 + 0.5 * Math.sin(SL.time.real * 10) : 0;
    text(ctx, p.callsign || (p.index ? 'P2' : 'P1'), 26, y, '700 17px Oxanium, sans-serif', C.rgba(pal.glow, 0.95));
    if (!p.alive) text(ctx, p.state === 'pod' ? 'EJECTED' : p.out ? 'OUT' : 'RESPAWN', 250, y, '700 15px Oxanium, sans-serif', '#ff8aa8', 'right');
    const by = y + 10;
    if (low) bar(ctx, 'hull-low-' + p.index, 26, by, 224, 12, k, C.mix('#ff2f6d', '#ffffff', pulse * 0.4), '#ff8a5c');
    else bar(ctx, 'hull-' + p.index, 26, by, 224, 12, k, pal.trim, '#f2fbff');
    if (p.maxShield > 0 && p.shield > 0) {
      ctx.fillStyle = grad(ctx, 'shield', 26, 0, 250, 0, [[0, 'rgba(120,200,255,0.65)'], [1, 'rgba(220,245,255,0.95)']]);
      rrect(ctx, 26, by + 15, 224 * U.clamp(p.shield / p.maxShield, 0, 1), 4, 2);
      ctx.fill();
    }
  }

  function drawLivesBombs(ctx, s) {
    const p = SL.world.players[0];
    const y = VH - 44;
    for (let i = 0; i < Math.min(s.lives, 8); i++) {
      const x = 32 + i * 26;
      ctx.fillStyle = C.rgba(SL.pal.player.trim, 0.95);
      ctx.beginPath();
      ctx.moveTo(x, y - 12);
      ctx.lineTo(x + 9, y + 8);
      ctx.lineTo(x, y + 3);
      ctx.lineTo(x - 9, y + 8);
      ctx.closePath();
      ctx.fill();
    }
    if (!p) return;
    const by = y - 34;
    for (let i = 0; i < p.bombs; i++) {
      const x = 32 + i * 26;
      SL.art.drawGlow(ctx, x, by, 13, '#ff7a3d', 0.85);
      ctx.fillStyle = '#ffe2c4';
      ctx.beginPath();
      ctx.arc(x, by, 4, 0, TAU);
      ctx.fill();
    }
    const w = p.weapon;
    text(ctx, String(w.type).toUpperCase() + '  L' + w.level, 26, by - 26, '700 16px Oxanium, sans-serif', '#c9f3ff');
  }

  function drawScore(ctx, s) {
    if (textCache.score !== s.score) { textCache.score = s.score; textCache.scoreStr = U.fmtInt(s.score); }
    if (textCache.credits !== s.credits) { textCache.credits = s.credits; textCache.creditsStr = U.fmtInt(s.credits); }
    const rx = VW - 26;
    text(ctx, 'SCORE', rx, 30, '600 13px Oxanium, sans-serif', 'rgba(160,190,220,0.85)', 'right');
    text(ctx, textCache.scoreStr, rx, 60, '700 30px Oxanium, sans-serif', '#eef6ff', 'right');
    if (s.mult > 1) {
      text(ctx, '×' + s.mult.toFixed(1), rx, 88, '800 20px Oxanium, sans-serif', '#ffd34d', 'right');
      ctx.fillStyle = 'rgba(255,211,77,0.75)';
      ctx.fillRect(rx - 60 * (s.multT / 2.5), 95, 60 * (s.multT / 2.5), 2.5);
    }
    ctx.fillStyle = SL.pal.credit;
    ctx.beginPath();
    ctx.moveTo(rx - 82, 108);
    ctx.lineTo(rx - 76, 116);
    ctx.lineTo(rx - 82, 124);
    ctx.lineTo(rx - 88, 116);
    ctx.closePath();
    ctx.fill();
    text(ctx, textCache.creditsStr, rx, 122, '700 17px Oxanium, sans-serif', '#ffe59a', 'right');
  }

  function drawBoss(ctx, dt) {
    const b = SL.game.boss;
    const want = b && !b.defeated ? 1 : 0;
    boss.shown = U.approach(boss.shown, want, dt * 3);
    if (boss.shown <= 0.01 || !b) return;
    const k = b.maxHp > 0 ? U.clamp(b.hp / b.maxHp, 0, 1) : 0;
    boss.hp = b.introDone ? U.approach(boss.hp, k, dt * 1.5) : U.approach(boss.hp, 1, dt * 0.7);
    ctx.globalAlpha = boss.shown;
    // portrait: a full-width bar under the panels; landscape: centered along the top between them
    const land = VW > VH;
    const w = land ? Math.min(640, VW - 620) : VW - 160, x = (VW - w) / 2, y = land ? 46 : 158;
    text(ctx, String(b.name || '').toUpperCase(), x, y - 12, '800 18px Oxanium, sans-serif', '#ffd0dc');
    if (b.title) text(ctx, b.title, x + w, y - 12, '500 14px "Barlow Semi Condensed", sans-serif', 'rgba(255,200,215,0.75)', 'right');
    bar(ctx, 'boss', x, y, w, 10, b.introDone ? boss.hp : boss.hp * 0.999, '#ff2f6d', '#ffb0c4');
    ctx.fillStyle = 'rgba(4,8,18,0.9)';
    for (const m of b.phaseMarks || []) ctx.fillRect(x + w * m - 1, y - 2, 2.5, 14);
    ctx.globalAlpha = 1;
  }

  /** The largest font size (up to `size`) at which str fits in maxW. */
  function fitSize(ctx, str, weight, size, family, maxW) {
    ctx.font = weight + ' ' + size + 'px ' + family;
    const w = ctx.measureText(str).width;
    return w > maxW ? Math.max(12, Math.floor(size * maxW / w)) : size;
  }

  function drawBanner(ctx, dt) {
    if (!banner && banners.length) banner = banners.shift();
    if (!banner) return;
    banner.t += dt;
    const t = banner.t, d = banner.dur;
    if (t >= d) { banner = null; return; }
    // long hazard names shrink to fit the screen (measured once per banner and screen width)
    if (banner.fitW !== VW) {
      banner.fitW = VW;
      banner.size = fitSize(ctx, banner.text, 800, 46, 'Oxanium, sans-serif', VW - 72);
      banner.subSize = fitSize(ctx, banner.sub, 600, 18, '"Barlow Semi Condensed", sans-serif', VW - 72);
    }
    const a = Math.min(1, t / 0.18, (d - t) / 0.35);
    const sc = 1 + 0.08 * Math.max(0, 1 - t / 0.25);
    const y = Math.round(VH * 0.367);
    ctx.globalAlpha = a * 0.75;
    ctx.fillStyle = grad(ctx, 'band' + VW, 0, 0, VW, 0, [[0, 'rgba(2,4,10,0)'], [0.2, 'rgba(2,4,10,0.7)'], [0.8, 'rgba(2,4,10,0.7)'], [1, 'rgba(2,4,10,0)']]);
    ctx.fillRect(0, y - 52, VW, banner.sub ? 104 : 80);
    ctx.globalAlpha = a;
    ctx.fillStyle = banner.color;
    ctx.fillRect(VW / 2 - 160 * a, y - 50, 320 * a, 2);
    ctx.save();
    ctx.translate(VW / 2, y);
    ctx.scale(sc, sc);
    text(ctx, banner.text, 0, 12 + (46 - banner.size) * 0.3, '800 ' + banner.size + 'px Oxanium, sans-serif', '#ffffff', 'center');
    ctx.restore();
    if (banner.sub) text(ctx, banner.sub, VW / 2, y + 42, '600 ' + banner.subSize + 'px "Barlow Semi Condensed", sans-serif', C.rgba(banner.color, 0.95), 'center');
    ctx.globalAlpha = 1;
  }

  let lastHud = 0;
  const HUD = SL.hud = {
    draw(ctx) {
      const now = SL.time.real;
      const dt = Math.min(0.6, Math.max(0, now - lastHud));
      lastHud = now;
      const g = SL.game, s = g.session;
      if (!s || (g.state !== 'mission' && g.state !== 'results')) { banners.length = 0; banner = null; return; }
      const ts = textScale(), R = SL.render;
      VW = (R.vw || W) / ts;
      VH = (R.vh || SL.H) / ts;
      ctx.scale(ts, ts);
      ctx.textBaseline = 'alphabetic';
      const players = SL.world.players;
      for (let i = 0; i < players.length; i++) if (!players[i].display) drawPlayerPanel(ctx, players[i], 34 + i * 48);
      drawScore(ctx, s);
      drawLivesBombs(ctx, s);
      drawBoss(ctx, dt);
      if (g.state === 'mission') drawBanner(ctx, g.paused ? 0 : dt);
    },

    banner(str, o) {
      o = o || {};
      const item = { text: String(str || ''), sub: o.sub || '', color: o.color || '#7fe3ff', dur: o.duration || 2.2, t: 0 };
      if (banner && banner.text === item.text) { banner.t = Math.min(banner.t, 0.2); return; }
      if (banners.length >= 3) banners.shift();
      banners.push(item);
    },

    touchButtons(show) {
      if (!touchEl) return;
      touchEl.hidden = !show;
    },
  };

  /** A round touch button that presses `act` for player 1; content defaults to the label and a count slot. */
  function touchButton(label, act, ...content) {
    const b = el('button', 'sl-touch-btn sl-touch-btn--' + act);
    b.type = 'button';
    b.tabIndex = -1;
    b.setAttribute('aria-label', label);
    b.append(...(content.length ? content : [el('b', '', label), el('span', '', '')]));
    b.addEventListener('pointerdown', (e) => { e.preventDefault(); SL.input.press(0, act); b.classList.add('is-down'); });
    // a click with no pointer (detail 0) comes from a screen reader, Voice Control or switch access
    b.addEventListener('click', (e) => { if (e.detail === 0) SL.input.press(0, act); });
    b.addEventListener('mousedown', (e) => e.preventDefault());
    const up = () => b.classList.remove('is-down');
    b.addEventListener('pointerup', up);
    b.addEventListener('pointercancel', up);
    b.addEventListener('pointerleave', up);
    return b;
  }

  function buildTouch() {
    touchEl = el('div', 'sl-touch');
    touchEl.hidden = true;
    bombBtn = touchButton('BOMB', 'bomb');
    pauseBtn = UI.pauseButton();
    // phones have no Escape key: Pause sits above the other two, out of the way of the thumb on BOMB
    touchEl.append(pauseBtn, touchButton('SKILL', 'skill'), bombBtn);
    uiEl.appendChild(touchEl);
  }

  SL.onBoot(() => {
    uiEl = document.getElementById('ui');
    if (!uiEl) return;
    toastEl = el('div', 'sl-toast');
    toastEl.setAttribute('role', 'status');
    uiEl.appendChild(toastEl);
    buildTouch();
    SL.bus.on('bossWarning', (e) => HUD.banner('WARNING', { sub: (e && e.name ? e.name + ' approaching' : 'Massive contact'), color: '#ff5c8a', duration: 2.6 }));
    SL.bus.on('hazardWarning', (e) => HUD.banner((e && e.text) || 'HAZARD', { sub: 'Hazard ahead', color: '#ffb53f', duration: 2.2 }));
    SL.bus.on('missionStart', () => { banners.length = 0; banner = null; boss.shown = 0; boss.hp = 1; });
    // the jets fly out on their own: nothing to pause, bomb or trigger until the results
    SL.bus.on('missionOutro', () => HUD.touchButtons(false));
    applyTextScale();
    SL.bus.on('settingsChanged', (e) => { if (e && e.key === 'textScale') applyTextScale(); });
    SL.bus.on('missionEnd', () => { banners.length = 0; banner = null; });
    try { if (document.fonts && document.fonts.load) { document.fonts.load('700 20px Oxanium'); document.fonts.load('500 20px "Barlow Semi Condensed"'); } } catch (e) { /* fonts API missing */ }
  });
})(window.SL = window.SL || {});
