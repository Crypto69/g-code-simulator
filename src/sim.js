/* Material removal on a flat stock.
   The stock top is a height map (one depth value per cell, 0 = untouched surface).
   Each move drags the tool shape through the map and keeps the lowest value. */
(function (root) {
  'use strict';

  const DETAIL = { draft: 3e5, std: 1e6, fine: 2.2e6 };

  /** opt: { toolType 'vbit'|'flat'|'ball', toolDia, toolAngle (included, deg), tipDia, surfZ, margin, detail, maxTex } */
  function Sim(P, opt) {
    const s = P.stats, b = s.contact || s.all || { x0: -5, y0: -5, x1: 5, y1: 5 };
    const m = opt.margin;
    const w = Math.max(1, b.x1 - b.x0 + 2 * m), h = Math.max(1, b.y1 - b.y0 + 2 * m);
    let cell = Math.sqrt(w * h / (DETAIL[opt.detail] || DETAIL.std));
    const maxT = Math.min(opt.maxTex || 4096, 4096);
    if (w / cell > maxT || h / cell > maxT) cell = Math.max(w, h) / maxT;
    this.P = P;
    this.W = Math.max(8, Math.ceil(w / cell)); this.H = Math.max(8, Math.ceil(h / cell));
    this.cell = cell; this.x0 = b.x0 - m; this.y0 = b.y0 - m; this.w = this.W * cell; this.h = this.H * cell;
    this.surf = opt.surfZ;
    this.hgt = new Float32Array(this.W * this.H);
    this.maxDepth = Math.max(s.maxDepth, 1e-3);
    this.thick = Math.max(this.maxDepth * 1.25, Math.max(this.w, this.h) * 0.1, 1);

    const R = Math.max(0.005, opt.toolDia / 2);
    const half = Math.min(89, Math.max(1, opt.toolAngle / 2)) * Math.PI / 180;
    this.tool = {
      type: opt.toolType === 'flat' ? 1 : opt.toolType === 'ball' ? 2 : 0,
      R, tan: Math.tan(half), tipR: Math.min(R, Math.max(0, opt.tipDia / 2))
    };

    // Checkpoints: saved copies of the map, so scrubbing backwards is quick.
    const NCP = opt.detail === 'fine' ? 10 : 16;
    this.cpSeg = new Int32Array(NCP); this.cpData = new Array(NCP).fill(null);
    this.cpOfSeg = new Int16Array(P.n + 1).fill(-1);
    const totalCut = P.cutCum[P.n];
    let k = 1;
    for (let i = 0; i < P.n && k < NCP; i++) {
      while (k < NCP && P.cutCum[i] >= totalCut * k / NCP && totalCut > 0) { this.cpSeg[k] = i; this.cpOfSeg[i] = k; k++; }
    }
    for (; k < NCP; k++) this.cpSeg[k] = P.n + 1;         // never reached
    this.cpScale = 65535 / (this.maxDepth * 1.001);
    this.seg = 0; this.u = 0; this.work = 0;
    this.dirty = { i0: 0, j0: 0, i1: this.W - 1, j1: this.H - 1 };
  }

  Sim.prototype.markAll = function () { this.dirty = { i0: 0, j0: 0, i1: this.W - 1, j1: this.H - 1 }; };
  Sim.prototype.clearDirty = function () { this.dirty = { i0: 1e9, j0: 1e9, i1: -1, j1: -1 }; };
  Sim.prototype.progress = function () { return this.seg + this.u; };

  /** Lower the map under the tool with its tip at (x, y) and zr below the surface (zr < 0). */
  Sim.prototype.stamp = function (x, y, zr) {
    const T = this.tool, cell = this.cell, W = this.W, H = this.H, h = this.hgt, R = T.R;
    let rc;
    if (T.type === 0) { rc = T.tipR - zr * T.tan; if (rc > R) rc = R; }
    else if (T.type === 1) rc = R;
    else rc = (-zr >= R) ? R : Math.sqrt(R * R - (R + zr) * (R + zr));
    const cx = (x - this.x0) / cell - 0.5, cy = (y - this.y0) / cell - 0.5, rcc = rc / cell;
    let i0 = Math.ceil(cx - rcc), i1 = Math.floor(cx + rcc), j0 = Math.ceil(cy - rcc), j1 = Math.floor(cy + rcc);
    if (i0 < 0) i0 = 0; if (j0 < 0) j0 = 0; if (i1 > W - 1) i1 = W - 1; if (j1 > H - 1) j1 = H - 1;
    if (i0 > i1 || j0 > j1) return;
    const d = this.dirty;
    if (i0 < d.i0) d.i0 = i0; if (i1 > d.i1) d.i1 = i1; if (j0 < d.j0) d.j0 = j0; if (j1 > d.j1) d.j1 = j1;
    const r2 = rcc * rcc, type = T.type, kk = cell / T.tan, tipc = T.tipR / cell, Rc = R / cell, Rc2 = Rc * Rc;
    for (let j = j0; j <= j1; j++) {
      const dy = j - cy, dy2 = dy * dy;
      if (dy2 > r2) continue;
      const hw = Math.sqrt(r2 - dy2);
      let a = Math.ceil(cx - hw), b = Math.floor(cx + hw);
      if (a < i0) a = i0; if (b > i1) b = i1;
      const row = j * W;
      if (type === 0) {
        for (let i = a; i <= b; i++) {
          const dx = i - cx, dd = Math.sqrt(dx * dx + dy2);
          const v = dd > tipc ? zr + (dd - tipc) * kk : zr;
          if (v < h[row + i]) h[row + i] = v;
        }
      } else if (type === 1) {
        for (let i = a; i <= b; i++) if (zr < h[row + i]) h[row + i] = zr;
      } else {
        for (let i = a; i <= b; i++) {
          const dx = i - cx, q = Rc2 - dx * dx - dy2;
          const v = zr + (Rc - Math.sqrt(q > 0 ? q : 0)) * cell;
          if (v < h[row + i]) h[row + i] = v;
        }
      }
    }
    this.work += (j1 - j0 + 1) * (i1 - i0 + 1) + 20;
  };

  /** Cut along move i between fractions ua and ub of its length. */
  Sim.prototype.stampRange = function (i, ua, ub) {
    const P = this.P, p = P.pos, o = i * 6, zs = this.surf;
    const z0 = p[o + 2], z1 = p[o + 5];
    this.work += 4;
    if ((z0 >= zs && z1 >= zs) || P.kind[i] === 3) return;
    const x0 = p[o], y0 = p[o + 1], dx = p[o + 3] - x0, dy = p[o + 4] - y0, dz = z1 - z0;
    let n = Math.ceil(Math.hypot(dx, dy) * (ub - ua) / this.cell);
    if (n < 1) n = 1;
    for (let k = 1; k <= n; k++) {
      const u = ua + (ub - ua) * k / n, z = z0 + dz * u - zs;
      if (z < 0) this.stamp(x0 + dx * u, y0 + dy * u, z);
    }
  };

  Sim.prototype.save = function (k) {
    const h = this.hgt, q = new Uint16Array(h.length), s = -this.cpScale;
    for (let i = 0; i < h.length; i++) q[i] = h[i] * s;
    this.cpData[k] = q;
  };

  Sim.prototype.restoreFor = function (tSeg) {
    let k = 0;
    for (let j = this.cpSeg.length - 1; j > 0; j--) if (this.cpData[j] && this.cpSeg[j] <= tSeg) { k = j; break; }
    const h = this.hgt;
    if (k === 0) { h.fill(0); this.seg = 0; }
    else { const q = this.cpData[k], s = -1 / this.cpScale; for (let i = 0; i < h.length; i++) h[i] = q[i] * s; this.seg = this.cpSeg[k]; }
    this.u = 0; this.markAll();
  };

  /** Bring the stock to the state at move tSeg, fraction tU. Returns true when caught up within the time budget. */
  Sim.prototype.advance = function (tSeg, tU, budgetMs) {
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    if (tSeg + tU < this.seg + this.u - 1e-9) this.restoreFor(tSeg);
    const tEnd = now() + budgetMs, n = this.P.n;
    this.work = 0;
    while (this.seg < n && (this.seg < tSeg || (this.seg === tSeg && this.u < tU))) {
      if (this.u === 0) { const k = this.cpOfSeg[this.seg]; if (k > 0 && !this.cpData[k]) this.save(k); }
      const endU = this.seg === tSeg ? tU : 1;
      this.stampRange(this.seg, this.u, endU);
      if (endU >= 1) { this.seg++; this.u = 0; } else this.u = endU;
      if (this.work > 120000) { this.work = 0; if (now() > tEnd) return false; }
    }
    return true;
  };

  root.StockSim = Sim;
})(typeof window !== 'undefined' ? window : globalThis);
