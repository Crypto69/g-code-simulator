/* G-code parser: turns program text into a flat list of straight moves.
   No DOM or WebGL here, so it also runs under Node for tests. */
(function (root) {
  'use strict';

  // Codes that need no action in a flat-stock simulation.
  const QUIET_G = new Set([17, 40, 43, 49, 54, 55, 56, 57, 58, 59, 61, 64, 80, 90, 91, 94, 98, 99, 20, 21]);
  const WORD = /([A-Za-z])\s*([+-]?(?:\d+\.?\d*|\.\d+))/g;
  const TOOL_HEADER = /\bT(\d+)\s+D=([\d.]+)(?:\s+CR=([\d.]+))?(?:\s+TAPER=([\d.]+)deg)?/i;

  function run(lines, safeZ) {
    let cap = 1 << 15, n = 0;
    let pos = new Float32Array(cap * 6), kind = new Uint8Array(cap), line = new Uint32Array(cap),
      feed = new Float32Array(cap), spin = new Float32Array(cap), tool = new Int16Array(cap),
      op = new Uint16Array(cap), dwell = new Float32Array(cap);
    function grow() {
      cap *= 2;
      const g = (A, k) => { const B = new A.constructor(cap * (k || 1)); B.set(A); return B; };
      pos = g(pos, 6); kind = g(kind); line = g(line); feed = g(feed); spin = g(spin); tool = g(tool); op = g(op); dwell = g(dwell);
    }
    const st = { x: 0, y: 0, z: safeZ, mode: -1, abs: true, unit: 1, feed: 0, spin: 0, spinOn: false, tool: 0, plane: 17 };
    const ops = [], notes = new Map(), toolTable = {}, tools = [];
    let maxZ = -Infinity, curLine = 0;
    const lineSeg = new Int32Array(lines.length).fill(-1);

    function note(key, text) {
      const e = notes.get(key);
      if (e) e.count++; else notes.set(key, { key, text, line: curLine, count: 1 });
    }
    // k: 0 rapid, 1 feed, 3 dwell
    function push(x0, y0, z0, x1, y1, z1, k, dw) {
      if (n === cap) grow();
      const o = n * 6;
      pos[o] = x0; pos[o + 1] = y0; pos[o + 2] = z0; pos[o + 3] = x1; pos[o + 4] = y1; pos[o + 5] = z1;
      kind[n] = k; line[n] = curLine; feed[n] = st.feed; spin[n] = st.spinOn ? st.spin : 0;
      tool[n] = st.tool; op[n] = Math.max(0, ops.length - 1); dwell[n] = dw || 0;
      if (lineSeg[curLine] < 0) lineSeg[curLine] = n;
      n++;
    }
    function arc(cw, x1, y1, z1, w) {
      const x0 = st.x, y0 = st.y, z0 = st.z;
      let cx, cy;
      if (w.hasR) {
        const dx = x1 - x0, dy = y1 - y0, d = Math.hypot(dx, dy);
        if (d < 1e-9) { push(x0, y0, z0, x1, y1, z1, 1); return; }
        const R = w.R * st.unit, h2 = R * R - d * d / 4, h = h2 > 0 ? Math.sqrt(h2) : 0;
        const sgn = (cw ? -1 : 1) * (R < 0 ? -1 : 1);
        cx = x0 + dx / 2 - sgn * dy / d * h; cy = y0 + dy / 2 + sgn * dx / d * h;
      } else { cx = x0 + w.I * st.unit; cy = y0 + w.J * st.unit; }
      const r = Math.hypot(x0 - cx, y0 - cy);
      const a0 = Math.atan2(y0 - cy, x0 - cx), a1 = Math.atan2(y1 - cy, x1 - cx);
      let sweep = a1 - a0;
      if (cw) { if (sweep >= -1e-9) sweep -= 2 * Math.PI; } else if (sweep <= 1e-9) sweep += 2 * Math.PI;
      const tol = 0.004, step = r > tol ? 2 * Math.acos(1 - tol / r) : 1;
      const cnt = Math.min(1440, Math.max(2, Math.ceil(Math.abs(sweep) / step)));
      let px = x0, py = y0, pz = z0;
      for (let k = 1; k <= cnt; k++) {
        const f = k / cnt, a = a0 + sweep * f;
        const qx = k === cnt ? x1 : cx + r * Math.cos(a), qy = k === cnt ? y1 : cy + r * Math.sin(a), qz = z0 + (z1 - z0) * f;
        push(px, py, pz, qx, qy, qz, 1); px = qx; py = qy; pz = qz;
      }
    }
    const commentOnly = s => { const t = s.trim(); return t.length > 1 && (t[0] === '(' || t[0] === ';'); };

    for (let i = 0; i < lines.length; i++) {
      curLine = i;
      let code = lines[i], comment = '';
      if (code.indexOf('(') >= 0) code = code.replace(/\(([^)]*)\)/g, (m, c) => { if (!comment) comment = c.trim(); return ' '; });
      const sc = code.indexOf(';');
      if (sc >= 0) { if (!comment) comment = code.slice(sc + 1).trim(); code = code.slice(0, sc); }
      code = code.trim();

      if (comment) {
        const th = TOOL_HEADER.exec(comment);
        if (th) {
          const parts = comment.split(' - ');
          toolTable[+th[1]] = { d: +th[2], cr: th[3] ? +th[3] : 0, taper: th[4] ? +th[4] : 0, desc: parts.length > 1 ? parts[parts.length - 1].trim() : '' };
        }
      }
      if (!code || code[0] === '%') {
        // A comment standing alone after a blank line, followed by code, names an operation.
        if (comment && !code && (i === 0 || lines[i - 1].trim() === '')) {
          const nx = i + 1 < lines.length ? lines[i + 1] : '';
          if (nx.trim() && !commentOnly(nx)) ops.push({ name: comment, line: i, seg: n });
        }
        continue;
      }

      const w = { hasX: false, hasY: false, hasZ: false, X: 0, Y: 0, Z: 0, I: 0, J: 0, R: 0, P: 0, hasR: false, hasIJ: false };
      let g53 = false, isDwell = false, home = false, end = false, m;
      WORD.lastIndex = 0;
      while ((m = WORD.exec(code))) {
        const c = m[1].toUpperCase(), v = +m[2];
        switch (c) {
          case 'G': {
            const g = Math.round(v * 10) / 10;
            if (g === 0 || g === 1 || g === 2 || g === 3) st.mode = g;
            else if (g === 4) isDwell = true;
            else if (g === 20) st.unit = 25.4;
            else if (g === 21) st.unit = 1;
            else if (g === 90) st.abs = true;
            else if (g === 91) st.abs = false;
            else if (g === 53) g53 = true;
            else if (g === 18 || g === 19) st.plane = g;
            else if (g === 17) st.plane = 17;
            else if (g === 28 || g === 30) home = true;
            else if (g === 80) st.mode = -1;
            else if (g === 41 || g === 42) note('G41', 'Cutter compensation (G41/G42) is ignored; the path is drawn as programmed.');
            else if (g >= 81 && g <= 89) { note('cycle', 'Canned drilling cycles (G81 to G89) are not simulated.'); st.mode = -1; }
            else if (g === 92) note('G92', 'G92 coordinate shifts are ignored.');
            else if (!QUIET_G.has(g)) note('G' + g, 'G' + g + ' is not simulated.');
            break;
          }
          case 'M':
            if (v === 3 || v === 4) st.spinOn = true;
            else if (v === 5) st.spinOn = false;
            else if (v === 2 || v === 30) end = true;
            break;
          case 'T': st.tool = v; if (tools.indexOf(v) < 0) tools.push(v); break;
          case 'S': st.spin = v; break;
          case 'F': st.feed = v * st.unit; break;
          case 'X': w.X = v; w.hasX = true; break;
          case 'Y': w.Y = v; w.hasY = true; break;
          case 'Z': w.Z = v; w.hasZ = true; break;
          case 'I': w.I = v; w.hasIJ = true; break;
          case 'J': w.J = v; w.hasIJ = true; break;
          case 'R': w.R = v; w.hasR = true; break;
          case 'P': w.P = v; break;
        }
      }

      if (isDwell) {
        push(st.x, st.y, st.z, st.x, st.y, st.z, 3, w.P);
      } else if (home) {
        note('G28', 'G28/G30 home moves are drawn as a straight retract to Z' + fmtZ(safeZ) + '.');
        push(st.x, st.y, st.z, st.x, st.y, safeZ, 0); st.z = safeZ;
      } else if (w.hasX || w.hasY || w.hasZ) {
        let nx = st.x, ny = st.y, nz = st.z;
        if (g53) {
          note('G53', 'G53 machine-coordinate moves are drawn as a retract to Z' + fmtZ(safeZ) + ', the highest Z in the program. Machine offsets are not known here.');
          if (w.hasZ) nz = safeZ;
          if (w.hasX || w.hasY) note('G53XY', 'G53 moves in X or Y are skipped.');
        } else {
          if (w.hasX) nx = st.abs ? w.X * st.unit : st.x + w.X * st.unit;
          if (w.hasY) ny = st.abs ? w.Y * st.unit : st.y + w.Y * st.unit;
          if (w.hasZ) nz = st.abs ? w.Z * st.unit : st.z + w.Z * st.unit;
          if (nz > maxZ) maxZ = nz;
        }
        if (st.mode === 0) push(st.x, st.y, st.z, nx, ny, nz, 0);
        else if (st.mode === 1) push(st.x, st.y, st.z, nx, ny, nz, 1);
        else if (st.mode === 2 || st.mode === 3) {
          if (st.plane !== 17) { note('plane', 'Arcs in the G18/G19 planes are drawn as straight lines.'); push(st.x, st.y, st.z, nx, ny, nz, 1); }
          else if (!w.hasR && !w.hasIJ) push(st.x, st.y, st.z, nx, ny, nz, 1);
          else arc(st.mode === 2, nx, ny, nz, w);
        } else {
          note('nomode', 'A move appears before any G0 or G1; it is treated as a feed move.');
          push(st.x, st.y, st.z, nx, ny, nz, 1);
        }
        st.x = nx; st.y = ny; st.z = nz;
      }
      if (end) break;
    }
    if (!ops.length) ops.push({ name: 'Program', line: 0, seg: 0 });
    return {
      n, pos: pos.subarray(0, n * 6), kind: kind.subarray(0, n), line: line.subarray(0, n), feed: feed.subarray(0, n),
      spin: spin.subarray(0, n), tool: tool.subarray(0, n), op: op.subarray(0, n), dwell: dwell.subarray(0, n),
      lineSeg, ops, notes: Array.from(notes.values()), toolTable, tools, maxZ, safeZ
    };
  }
  function fmtZ(z) { return (z >= 0 ? '+' : '') + (+z.toFixed(3)); }

  /** Parse program text. Runs twice: once to learn the highest Z, then for real. */
  function parse(text) {
    const lines = text.split(/\r\n|\r|\n/);
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    const first = run(lines, 0);
    const safeZ = isFinite(first.maxZ) ? first.maxZ : 10;
    const P = run(lines, safeZ);
    P.lines = lines;
    // For every line, the first move at or after it (used when you click a line).
    const nextSeg = new Int32Array(lines.length);
    let nx = P.n;
    for (let i = lines.length - 1; i >= 0; i--) { if (P.lineSeg[i] >= 0) nx = P.lineSeg[i]; nextSeg[i] = nx; }
    P.nextSeg = nextSeg;
    return P;
  }

  /** Work out timing and safety figures. Depends on the rapid rate and the surface height. */
  function analyse(P, rapidRate, surfZ) {
    const n = P.n, pos = P.pos;
    const T0 = new Float64Array(n + 1), dk = new Uint8Array(n), cum = new Float32Array(n + 1), cutCum = new Float64Array(n + 1);
    const s = {
      cutLen: 0, rapidLen: 0, feedTime: 0, rapidTime: 0, minZ: Infinity, lowRapid: Infinity,
      hazards: 0, hazardLine: -1, dry: 0, dryLine: -1, noFeed: 0, contact: null, all: null
    };
    const ext = (b, x, y) => { if (!b) return { x0: x, y0: y, x1: x, y1: y }; if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y; return b; };
    let t = 0, dist = 0, cc = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 6, x0 = pos[o], y0 = pos[o + 1], z0 = pos[o + 2], x1 = pos[o + 3], y1 = pos[o + 4], z1 = pos[o + 5];
      const len = Math.hypot(x1 - x0, y1 - y0, z1 - z0), lenXY = Math.hypot(x1 - x0, y1 - y0);
      const below = Math.min(z0, z1) < surfZ - 1e-6;
      T0[i] = t; cum[i] = dist; cutCum[i] = cc;
      let k = P.kind[i], d = 0;
      if (k === 0) {
        d = len / rapidRate * 60; s.rapidLen += len; s.rapidTime += d;
        if (lenXY > 1e-9 && Math.min(z0, z1) < s.lowRapid) s.lowRapid = Math.min(z0, z1);
        if (below) { k = 5; s.hazards++; if (s.hazardLine < 0) s.hazardLine = P.line[i]; }
      } else if (k === 1) {
        let f = P.feed[i]; if (!(f > 0)) { f = 100; s.noFeed++; }
        d = len / f * 60; s.cutLen += len; s.feedTime += d;
        if (below && P.spin[i] === 0) { s.dry++; if (s.dryLine < 0) s.dryLine = P.line[i]; }
      } else d = P.dwell[i];
      if (below) { s.contact = ext(s.contact, x0, y0); s.contact = ext(s.contact, x1, y1); cc += lenXY + 1e-3; }
      if (i > 0 || k !== 0) { s.all = ext(s.all, x1, y1); }
      if (z1 < s.minZ) s.minZ = z1;
      dk[i] = k; t += d; dist += len;
    }
    T0[n] = t; cum[n] = dist; cutCum[n] = cc;
    P.T0 = T0; P.total = t; P.dk = dk; P.cum = cum; P.cutCum = cutCum; P.stats = s;
    s.maxDepth = isFinite(s.minZ) ? Math.max(0, surfZ - s.minZ) : 0;
    return P;
  }

  /** Tool shape guessed from a Fusion-style header comment, or null. */
  function detectTool(P) {
    let t = null;
    for (let i = 0; i < P.n && t === null; i++) if (P.kind[i] === 1) t = P.tool[i];
    const e = P.toolTable[t] || P.toolTable[Object.keys(P.toolTable)[0]];
    if (!e) return null;
    const out = { number: t, dia: e.d, desc: e.desc, type: 'flat', angle: 60, tip: 0 };
    if (e.taper > 0) { out.type = 'vbit'; out.angle = 2 * e.taper; }
    else if (e.cr > 0 && e.cr >= e.d / 2 - 1e-6) out.type = 'ball';
    return out;
  }

  root.GCode = { parse, analyse, detectTool };
})(typeof window !== 'undefined' ? window : globalThis);
