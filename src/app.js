/* App: loads a program, runs the clock, and keeps the readouts, listing and 3D view in step. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const SAMPLE = { url: 'sample-g-code-lettering.txt', name: 'g-code-lettering.nc' };
  const ROW = 20;

  const MATERIALS = {
    brass: { top: [0.80, 0.63, 0.30], cut: [0.98, 0.85, 0.52], spec: 0.5, coat: 0.02, grain: 1 },
    alu: { top: [0.68, 0.70, 0.73], cut: [0.91, 0.92, 0.94], spec: 0.55, coat: 0.02, grain: 1 },
    anodised: { top: [0.07, 0.075, 0.085], cut: [0.86, 0.87, 0.89], spec: 0.45, coat: 0.012, grain: 1 },
    laminate: { top: [0.09, 0.09, 0.10], cut: [0.94, 0.94, 0.92], spec: 0.12, coat: 0.06, grain: 0 }
  };
  // Settings. Each key is also the id of its form control.
  const S = { toolType: 'vbit', toolDia: 2, toolAngle: 60, tipDia: 0, surfZ: 0, margin: 1, rapid: 1500, detail: 'std',
    material: 'brass', pathMode: 'trail', showTool: true, ghost: false, depth: false, speed: 60 };
  const GEOMETRY = ['toolType', 'toolDia', 'toolAngle', 'tipDia', 'surfZ', 'margin', 'detail'];

  let P = null, sim = null, view = null, fileName = '';
  let T = 0, playing = false, follow = true, last = 0, needDraw = true, caughtUp = true;
  const cur = { seg: 0, u: 0, pos: [0, 0, 0], line: -1 };
  let shown = {};      // last values written to the DOM, to avoid needless updates

  // ---------- boot ----------
  function boot(saved) {
    try { view = new StockView($('gl')); }
    catch (e) { message('This simulator needs WebGL 2, which this browser did not provide.'); return; }
    if (saved && saved.S) Object.assign(S, saved.S);
    syncControls(); readTheme(); bindUI();
    new ResizeObserver(() => { if (view.resize()) needDraw = true; }).observe($('viewport'));
    view.resize();
    requestAnimationFrame(frame);
    fetch(SAMPLE.url).then(r => { if (!r.ok) throw new Error(r.status); return r.text(); })
      .then(t => load(SAMPLE.name, t, saved))
      .catch(() => { $('fileName').textContent = 'No file loaded'; message('The sample file could not be loaded. Open a G-code file to begin.'); });
  }

  function message(text) { const m = $('vpMsg'); m.textContent = text || ''; m.hidden = !text; }

  function load(name, text, saved) {
    let prog;
    try { prog = GCode.parse(text); } catch (e) { message('That file could not be read as G-code.'); return; }
    if (!prog.n) { message('No G0 or G1 moves were found in ' + name + '.'); return; }
    message('');
    P = prog; fileName = name; playing = false;
    const keepSetup = saved && saved.S && saved.name === name;
    if (!keepSetup) {
      const t = GCode.detectTool(P);
      if (t) { S.toolType = t.type; S.toolDia = t.dia; S.toolAngle = t.angle; S.tipDia = t.tip; }
      P.detected = t;
      GCode.analyse(P, S.rapid, S.surfZ);
      const b = P.stats.contact || P.stats.all;
      S.margin = b ? Math.max(1, Math.round(Math.max(b.x1 - b.x0, b.y1 - b.y0) * 0.6) / 10) : 1;
    } else P.detected = GCode.detectTool(P);
    syncControls();
    rebuild(true);
    T = saved && saved.name === name && saved.t != null ? clamp(saved.t, 0, P.total) : P.total;   // open on the finished part
    $('fileName').textContent = name;
    $('fileMeta').textContent = P.lines.length.toLocaleString() + ' lines · ' + P.n.toLocaleString() + ' moves';
    buildList(); shown = {}; needDraw = true; updatePlay();
  }

  /** Recompute timing, stock and GL buffers after a new file or a setup change. */
  function rebuild(refit) {
    const frac = P.total ? T / P.total : 1;
    GCode.analyse(P, S.rapid, S.surfZ);
    T = frac * P.total;
    sim = new StockSim(P, Object.assign({ maxTex: view.maxTex }, S));
    view.setSim(sim); view.setPath(P);
    if (refit) { view.cam.az = -0.5; view.cam.el = 0.9; view.fit(); }
    $('tTotal').textContent = clock(P.total);
    $('legendMax').textContent = '−' + sim.maxDepth.toFixed(2) + ' mm';
    renderOps(); renderChecks(); shown = {}; needDraw = true;
  }

  // ---------- time and position ----------
  function locate(t) {
    const T0 = P.T0; let lo = 0, hi = P.n - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (T0[mid] < t) lo = mid; else hi = mid - 1; }
    const d = T0[lo + 1] - T0[lo], u = d > 0 ? clamp((t - T0[lo]) / d, 0, 1) : (t > T0[lo] ? 1 : 0);
    const o = lo * 6, p = P.pos;
    cur.seg = lo; cur.u = u; cur.line = P.line[lo];
    cur.pos[0] = p[o] + (p[o + 3] - p[o]) * u; cur.pos[1] = p[o + 1] + (p[o + 4] - p[o + 1]) * u; cur.pos[2] = p[o + 2] + (p[o + 5] - p[o + 2]) * u;
  }
  function seek(t) { T = clamp(t, 0, P.total); needDraw = true; }
  function step(dir) {
    if (!P) return;
    playing = false; locate(T);
    let i = cur.seg;
    if (dir > 0) { if (cur.u >= 1) i++; while (i < P.n - 1 && P.T0[i + 1] <= T) i++; seek(i < P.n ? P.T0[i + 1] : P.total); }
    else { while (i > 0 && P.T0[i] >= T) i--; seek(P.T0[i]); }
    updatePlay();
  }
  function togglePlay() {
    if (!P) return;
    if (!playing && T >= P.total - 1e-6) T = 0;
    playing = !playing; if (playing) setFollow(true);
    updatePlay(); needDraw = true;
  }

  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (P && sim) {
      if (playing) { T = Math.min(P.total, T + dt * S.speed); needDraw = true; if (T >= P.total) { playing = false; updatePlay(); } }
      if (needDraw || !caughtUp) {
        locate(T);
        caughtUp = sim.advance(cur.seg, cur.u, 11);
        view.upload();
        view.draw({ pos: cur.pos, seg: cur.seg, u: cur.u, path: S.pathMode, showTool: S.showTool, ghost: S.ghost, depth: S.depth, material: MATERIALS[S.material] || MATERIALS.brass });
        hud(); needDraw = false;
      }
    } else if (needDraw && view) { view.draw({}); needDraw = false; }
    requestAnimationFrame(frame);
  }

  // ---------- readouts ----------
  const num = v => (v < 0 ? '−' : '+') + Math.abs(v).toFixed(3);
  function clock(s) { s = Math.round(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), ss = String(s % 60).padStart(2, '0'); return h ? h + ':' + String(m).padStart(2, '0') + ':' + ss : m + ':' + ss; }
  function set(id, v) { if (shown[id] !== v) { shown[id] = v; $(id).textContent = v; } }

  function hud() {
    const i = cur.seg, k = P.dk[i], o = i * 6, p = P.pos;
    set('dX', num(cur.pos[0])); set('dY', num(cur.pos[1])); set('dZ', num(cur.pos[2] === 0 ? 0 : cur.pos[2]));
    set('dF', k === 0 || k === 5 ? 'rapid' : k === 3 ? 'dwell' : Math.round(P.feed[i]) + ' mm/min');
    set('dS', P.spin[i] ? Math.round(P.spin[i]) + ' rpm' : 'off');
    set('dT', 'T' + P.tool[i]);
    set('tNow', clock(T));
    set('lineInfo', 'Line ' + (cur.line + 1).toLocaleString() + ' of ' + P.lines.length.toLocaleString());
    const op = P.ops[P.op[i]];
    set('opChip', (P.ops.length > 1 ? 'Op ' + (P.op[i] + 1) + ' of ' + P.ops.length + ' · ' : '') + (op ? op.name : ''));
    let s = 'idle', label = 'Ready';
    const below = Math.min(p[o + 2], p[o + 5]) < S.surfZ - 1e-6, vertical = Math.hypot(p[o + 3] - p[o], p[o + 4] - p[o + 1]) < 1e-6;
    if (T >= P.total - 1e-6) { s = 'done'; label = 'Finished'; }
    else if (T <= 0) { s = 'idle'; label = playing ? 'Starting' : 'Ready'; }
    else if (k === 5) { s = 'bad'; label = 'Rapid in stock'; }
    else if (k === 0) { s = 'rapid'; label = 'Rapid'; }
    else if (k === 3) { s = 'idle'; label = 'Dwell'; }
    else if (vertical) { s = 'cut'; label = p[o + 5] < p[o + 2] ? 'Plunge' : 'Retract'; }
    else { s = below ? 'cut' : 'idle'; label = below ? 'Cutting' : 'Feed move'; }
    if (shown.state !== label) { shown.state = label; const c = $('stateChip'); c.textContent = label; c.dataset.s = s; }
    const sv = Math.round(T / P.total * 100000);
    if (shown.scrub !== sv && document.activeElement !== $('scrub')) { shown.scrub = sv; $('scrub').value = sv; }
    else if (shown.scrub !== sv) shown.scrub = sv;
    const busy = !caughtUp;
    if (shown.busy !== busy) { shown.busy = busy; $('busy').hidden = !busy; }
    if (busy) $('busyBar').style.width = (100 * clamp(sim.progress() / Math.max(1, cur.seg + cur.u), 0, 1)).toFixed(1) + '%';
    if (shown.line !== cur.line) { shown.line = cur.line; if (follow) scrollToLine(cur.line); renderRows(); }
  }
  function updatePlay() {
    $('playIcon').setAttribute('d', playing ? 'M6 4h4v16H6zM14 4h4v16h-4z' : 'M7 4v16l13-8z');
    const atEnd = P && T >= P.total - 1e-6;
    $('playText').textContent = playing ? 'Pause' : atEnd ? 'Replay' : 'Run';
    $('play').setAttribute('aria-label', playing ? 'Pause' : atEnd ? 'Replay from the start' : 'Run');
  }

  // ---------- operations and checks ----------
  function renderOps() {
    const box = $('ops'); box.textContent = '';
    P.ops.forEach((op, k) => {
      const b = document.createElement('button'); b.type = 'button';
      const t = P.T0[Math.min(op.seg, P.n)], f = P.total ? t / P.total : 0;
      b.textContent = op.name; b.title = 'Jump to ' + op.name; b.style.left = (f * 100).toFixed(2) + '%';
      if (f > 0.6) b.className = 'end';
      b.addEventListener('click', () => seek(t));
      box.appendChild(b);
    });
  }
  function renderChecks() {
    const s = P.stats, ul = $('checks'); ul.textContent = '';
    const z = v => 'Z' + (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(3);
    let worst = 'ok';
    const add = (state, html, line) => {
      const li = document.createElement('li'); li.dataset.s = state;
      const span = document.createElement('span'); span.innerHTML = html; li.appendChild(span);
      if (line != null && line >= 0) {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = 'line ' + (line + 1).toLocaleString();
        b.addEventListener('click', () => { seek(P.T0[P.nextSeg[line]]); setFollow(true); });
        span.append(' ', b);
      }
      ul.appendChild(li);
      if (state === 'bad' || (state === 'warn' && worst === 'ok')) worst = state;
    };
    if (s.hazards) add('bad', '<b>' + s.hazards + '</b> rapid move' + (s.hazards > 1 ? 's go' : ' goes') + ' below the surface, first at', s.hazardLine);
    else add('ok', 'No rapid moves below the surface');
    if (isFinite(s.lowRapid)) add(s.lowRapid <= S.surfZ ? 'bad' : 'ok', 'Lowest sideways rapid at <b>' + z(s.lowRapid) + '</b>');
    if (s.dry) add('warn', '<b>' + s.dry + '</b> cutting move' + (s.dry > 1 ? 's' : '') + ' with the spindle stopped, first at', s.dryLine);
    if (s.noFeed) add('warn', '<b>' + s.noFeed + '</b> feed move' + (s.noFeed > 1 ? 's have' : ' has') + ' no feed rate; 100 mm/min assumed');
    if (!s.contact) add('warn', 'Nothing goes below the surface. Check Surface Z in Setup.');
    else add('', 'Deepest cut <b>' + z(s.minZ) + '</b>, ' + (sim.maxDepth).toFixed(3) + ' mm below the surface');
    if (s.contact) add('', 'Cut area <b>' + (s.contact.x1 - s.contact.x0).toFixed(2) + ' × ' + (s.contact.y1 - s.contact.y0).toFixed(2) + ' mm</b>, stock ' + sim.w.toFixed(1) + ' × ' + sim.h.toFixed(1) + ' mm');
    add('', 'Feed travel <b>' + (s.cutLen / 1000).toFixed(2) + ' m</b>, rapid travel <b>' + (s.rapidLen / 1000).toFixed(2) + ' m</b>');
    add('', 'Run time about <b>' + clock(P.total) + '</b> with rapids at ' + S.rapid + ' mm/min');
    if (P.tools.length > 1) add('warn', 'The program uses ' + P.tools.length + ' tools. The stock is cut with the one shape set in Setup.');
    for (const n of P.notes) add('', esc(n.text) + (n.count > 1 ? ' (' + n.count + ' times)' : ''), n.line);
    const badge = $('checkBadge'); badge.dataset.s = worst;
    badge.textContent = worst === 'ok' ? 'No problems found' : worst === 'bad' ? 'Problems found' : 'Check notes';
    const d = P.detected, shape = { vbit: 'V-bit ' + S.toolAngle + '°', flat: 'flat end mill', ball: 'ball nose' }[S.toolType];
    $('toolNote').textContent = d ? 'From the file header: T' + d.number + ', Ø' + d.dia + ' mm' + (d.desc ? ', ' + d.desc : '') + '. Simulated as ' + shape + '.' : 'No tool details in the file. Simulated as ' + shape + ', Ø' + S.toolDia + ' mm.';
  }

  // ---------- G-code listing (only the visible rows exist in the page) ----------
  const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const paint = s => esc(s).replace(/(\([^)]*\)|;.*$)|([GMTgmt]\s*\d+\.?\d*)|([FSfs]\s*[\d.]+)/g, (m, c, g, f) => c ? '<i>' + c + '</i>' : g ? '<b>' + g + '</b>' : '<u>' + f + '</u>');
  function buildList() { $('spacer').style.height = P.lines.length * ROW + 'px'; $('scroller').scrollTop = 0; renderRows(); }
  function renderRows() {
    if (!P) return;
    const sc = $('scroller'), first = Math.max(0, Math.floor(sc.scrollTop / ROW) - 4), count = Math.ceil((sc.clientHeight || 300) / ROW) + 8;
    const end = Math.min(P.lines.length, first + count);
    let html = '';
    for (let i = first; i < end; i++) html += '<div class="r' + (i === cur.line ? ' cur' : '') + '" data-i="' + i + '"><span class="n">' + (i + 1) + '</span><span>' + paint(P.lines[i]) + '</span></div>';
    const rows = $('rows'); rows.style.transform = 'translateY(' + first * ROW + 'px)'; rows.innerHTML = html;
  }
  let autoScroll = 0;
  function scrollToLine(line) {
    const sc = $('scroller'), y = line * ROW, top = sc.scrollTop, h = sc.clientHeight;
    if (y < top + ROW * 2 || y > top + h - ROW * 3) { autoScroll = performance.now(); sc.scrollTop = Math.max(0, y - h * 0.4); }
  }
  function setFollow(on) { follow = on; $('follow').setAttribute('aria-pressed', on ? 'true' : 'false'); if (on && P) scrollToLine(cur.line); }

  // ---------- controls ----------
  function syncControls() {
    for (const k in S) { const el = $(k); if (!el) continue; if (el.type === 'checkbox') el.checked = !!S[k]; else el.value = S[k]; }
    $('legend').hidden = !S.depth;
    $('toolAngle').disabled = $('tipDia').disabled = S.toolType !== 'vbit';
  }
  function readTheme() {
    const cs = getComputedStyle(document.documentElement);
    const rgb = (name, fb) => { const v = cs.getPropertyValue(name).trim(), m = /^#([0-9a-f]{6})$/i.exec(v); const n = parseInt(m ? m[1] : fb, 16); return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255]; };
    view.bg = rgb('--viewport', '24476f');
    const pal = [rgb('--rapid', 'ff4f9a'), rgb('--feed', '1e6bff'), [0.93, 0.27, 0.27], [0.2, 0.72, 0.42], [0.35, 0.55, 1], [1, 0.16, 0.1]];
    pal.forEach((c, i) => view.pal.set([c[0], c[1], c[2], 1], i * 4));
    needDraw = true;
  }

  function bindUI() {
    for (const k in S) {
      const el = $(k); if (!el) continue;
      el.addEventListener('change', () => {
        if (el.type === 'checkbox') S[k] = el.checked;
        else if (el.type === 'number' || k === 'speed') { const v = parseFloat(el.value); if (!isFinite(v)) { el.value = S[k]; return; } S[k] = el.min !== '' ? Math.max(+el.min, v) : v; el.value = S[k]; }
        else S[k] = el.value;
        syncControls();
        if (!P) return;
        if (GEOMETRY.indexOf(k) >= 0 || k === 'rapid') rebuild(k === 'margin' || k === 'surfZ');
        needDraw = true;
      });
    }
    $('play').addEventListener('click', togglePlay);
    $('toStart').addEventListener('click', () => { if (P) { playing = false; seek(0); updatePlay(); } });
    $('toEnd').addEventListener('click', () => { if (P) { playing = false; seek(P.total); updatePlay(); } });
    $('stepBack').addEventListener('click', () => step(-1));
    $('stepFwd').addEventListener('click', () => step(1));
    $('scrub').addEventListener('input', e => { if (P) { seek(e.target.value / 100000 * P.total); updatePlay(); } });
    $('follow').addEventListener('click', () => setFollow(!follow));

    const sc = $('scroller');
    sc.addEventListener('scroll', () => { if (performance.now() - autoScroll > 250 && playing) setFollow(false); renderRows(); }, { passive: true });
    $('rows').addEventListener('click', e => {
      const r = e.target.closest('.r'); if (!r || !P) return;
      const s = P.nextSeg[+r.dataset.i]; playing = false;
      seek(s < P.n ? P.T0[s + 1] : P.total); updatePlay();
    });

    // views
    const setView = (az, el) => { view.cam.az = az; view.cam.el = el; view.fit(); needDraw = true; };
    $('vIso').addEventListener('click', () => setView(-0.5, 0.9));
    $('vTop').addEventListener('click', () => setView(0, 1.5706));
    $('vFront').addEventListener('click', () => setView(0, 0.3));
    $('vFit').addEventListener('click', () => { view.fit(); needDraw = true; });
    $('zIn').addEventListener('click', () => { view.zoom(0.8); needDraw = true; });
    $('zOut').addEventListener('click', () => { view.zoom(1.25); needDraw = true; });

    // orbit, pan, zoom
    const cv = $('gl'), ptrs = new Map(); let panning = false, pinch = 0;
    cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY }); panning = e.button === 1 || e.button === 2 || e.shiftKey; pinch = 0; });
    cv.addEventListener('pointermove', e => {
      const p = ptrs.get(e.pointerId); if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
      if (ptrs.size === 1) { if (panning) view.pan(dx, dy); else view.orbit(dx, dy); }
      else if (ptrs.size === 2) {
        const [a, b] = Array.from(ptrs.values()), d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch) view.zoom(pinch / Math.max(1, d)); pinch = d; view.pan(dx / 2, dy / 2);
      }
      needDraw = true;
    });
    const up = e => { ptrs.delete(e.pointerId); pinch = 0; };
    cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
    cv.addEventListener('contextmenu', e => e.preventDefault());
    cv.addEventListener('wheel', e => { e.preventDefault(); view.zoom(Math.exp(clamp(e.deltaY, -120, 120) * 0.0018)); needDraw = true; }, { passive: false });

    // files: button, drop
    $('openBtn').addEventListener('click', () => $('fileInput').click());
    const readFile = f => { if (!f) return; const r = new FileReader(); r.onload = () => load(f.name, String(r.result)); r.onerror = () => message('That file could not be read.'); r.readAsText(f); };
    $('fileInput').addEventListener('change', e => { readFile(e.target.files[0]); e.target.value = ''; });
    addEventListener('dragover', e => e.preventDefault());
    addEventListener('drop', e => { e.preventDefault(); readFile(e.dataTransfer.files[0]); });

    // close a menu when clicking elsewhere or pressing Escape
    addEventListener('pointerdown', e => document.querySelectorAll('details.pop[open]').forEach(d => { if (!d.contains(e.target)) d.open = false; }));

    addEventListener('keydown', e => {
      if (e.key === 'Escape') { document.querySelectorAll('details.pop[open]').forEach(d => { d.open = false; }); return; }
      const t = e.target, tag = t.tagName;
      if (e.metaKey || e.ctrlKey || e.altKey || tag === 'SELECT' || tag === 'TEXTAREA' || (tag === 'INPUT' && t.type !== 'checkbox')) return;
      const onButton = tag === 'BUTTON' || tag === 'SUMMARY';
      switch (e.key) {
        case ' ': if (onButton) return; togglePlay(); break;
        case 'ArrowRight': step(1); break;
        case 'ArrowLeft': step(-1); break;
        case 'Home': if (P) { playing = false; seek(0); updatePlay(); } break;
        case 'End': if (P) { playing = false; seek(P.total); updatePlay(); } break;
        case ']': case '[': { const el = $('speed'), i = clamp(el.selectedIndex + (e.key === ']' ? 1 : -1), 0, el.options.length - 1); el.selectedIndex = i; S.speed = +el.value; break; }
        case '1': $('vIso').click(); break;
        case '2': $('vTop').click(); break;
        case '3': $('vFront').click(); break;
        case '0': $('vFit').click(); break;
        default: return;
      }
      e.preventDefault();
    });

    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', readTheme);
    new MutationObserver(readTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    // Markdown export of the hosted page gets the whole listing, not only the visible rows.
    addEventListener('claude:export', e => { try { if (P) e.detail.setRows('#rows', P.lines.map((l, i) => ({ Line: String(i + 1), 'G-code': l }))); } catch (_) { /* optional */ } });
  }

  // Keep position and setup across a reload of the hosted page, where that is offered.
  const hot = window.claude && window.claude.hot;
  try { if (hot && hot.snapshot) hot.snapshot(() => ({ S: Object.assign({}, S), t: T, name: fileName })); } catch (_) { /* optional */ }
  if (hot && hot.ready) hot.ready(d => boot(d || {})); else boot((hot && hot.data) || {});
})();
