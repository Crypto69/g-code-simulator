/* WebGL 2 drawing: the stock (height map), toolpath lines, the tool and the origin marker. */
(function (root) {
  'use strict';

  const VS_STOCK = `#version 300 es
layout(location=0) in vec2 aUV;
uniform sampler2D uH; uniform mat4 uVP; uniform vec4 uRect; uniform float uSurf;
out vec2 vUV; out vec3 vP;
void main(){ float h = texture(uH, aUV).r; vec3 p = vec3(uRect.xy + aUV*uRect.zw, uSurf + h); vP = p; vUV = aUV; gl_Position = uVP*vec4(p,1.); }`;

  const FS_STOCK = `#version 300 es
precision highp float; precision highp sampler2D;
in vec2 vUV; in vec3 vP;
uniform sampler2D uH; uniform vec2 uTexel;
uniform float uCell, uCoat, uMaxD, uSpec, uGrain; uniform vec3 uEye, uLight, uTop, uCut; uniform int uMode;
out vec4 o;
vec3 ramp(float t){
  const vec3 c0=vec3(.99,.91,.64), c1=vec3(.98,.60,.35), c2=vec3(.80,.28,.45), c3=vec3(.45,.12,.55), c4=vec3(.12,.06,.35);
  t = clamp(t,0.,1.)*4.;
  return t<1. ? mix(c0,c1,t) : t<2. ? mix(c1,c2,t-1.) : t<3. ? mix(c2,c3,t-2.) : mix(c3,c4,t-3.);
}
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
void main(){
  float h  = texture(uH, vUV).r;
  float hl = texture(uH, vUV - vec2(uTexel.x,0.)).r, hr = texture(uH, vUV + vec2(uTexel.x,0.)).r;
  float hd = texture(uH, vUV - vec2(0.,uTexel.y)).r, hu = texture(uH, vUV + vec2(0.,uTexel.y)).r;
  vec3 n = normalize(vec3(hl-hr, hd-hu, 2.*uCell));
  vec3 v = normalize(uEye - vP), hv = normalize(uLight + v);
  float diff = max(dot(n,uLight),0.);
  float cut = smoothstep(0., uCoat, -h);
  float deep = smoothstep(0., uMaxD, -h);
  vec3 col;
  if (uMode == 1) {
    col = mix(vec3(.84,.85,.86), ramp(-h/uMaxD), cut) * (.62 + .38*diff);
  } else {
    float g = hash(floor(vec2(vP.x*uGrain*.06, vP.y*uGrain)));
    float fade = clamp(1. - fwidth(vP.y)*uGrain*1.5, 0., 1.);
    vec3 top = uTop * (1. + (g-.5)*.09*fade*step(.001,uGrain));
    col = mix(top, uCut, cut) * (.40 + .60*diff) * (1. - .28*deep*cut);
    col += pow(max(dot(n,hv),0.), 36.) * uSpec * (.35 + .65*cut);
  }
  o = vec4(col,1.);
}`;

  const VS_LIT = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm;
uniform mat4 uVP; uniform vec3 uOffset;
out vec3 vP; out vec3 vN;
void main(){ vec3 p = aPos + uOffset; vP = p; vN = aNrm; gl_Position = uVP*vec4(p,1.); }`;

  const FS_LIT = `#version 300 es
precision highp float;
in vec3 vP; in vec3 vN;
uniform vec3 uEye, uLight; uniform vec4 uColor; uniform float uSpec;
out vec4 o;
void main(){
  vec3 n = normalize(vN), v = normalize(uEye - vP), hv = normalize(uLight + v);
  float diff = max(dot(n,uLight),0.) * .6 + max(dot(n, normalize(vec3(.6,-.5,.3))),0.) * .25;
  vec3 c = uColor.rgb*(.36 + diff) + pow(max(dot(n,hv),0.), 28.)*uSpec;
  o = vec4(c, uColor.a);
}`;

  const VS_LINE = `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec3 aP0; layout(location=2) in vec3 aP1; layout(location=3) in vec3 aMeta;
uniform mat4 uVP; uniform vec2 uView; uniform float uWidth, uBias, uNear, uBase;
out float vKind; out float vDist; out float vIdx;
void main(){
  vec4 a = uVP*vec4(aP0,1.), b = uVP*vec4(aP1,1.);
  float d0 = aMeta.y, d1 = aMeta.z;
  vKind = aMeta.x; vDist = d0; vIdx = uBase + float(gl_InstanceID);
  if (a.w < uNear && b.w < uNear) { gl_Position = vec4(2.,2.,2.,1.); return; }
  if (a.w < uNear) { float t = (uNear-a.w)/(b.w-a.w); a = mix(a,b,t); d0 = mix(d0,d1,t); }
  else if (b.w < uNear) { float t = (uNear-b.w)/(a.w-b.w); b = mix(b,a,t); d1 = mix(d1,d0,t); }
  vec2 sa = a.xy/a.w*uView*.5, sb = b.xy/b.w*uView*.5;
  vec2 dir = sb - sa; float len = length(dir); dir = len > 1e-5 ? dir/len : vec2(1.,0.);
  vec2 nrm = vec2(-dir.y, dir.x);
  vec4 p = mix(a,b,aCorner.x);
  p.xy += nrm*aCorner.y*uWidth*.5/(uView*.5)*p.w;
  p.z -= uBias*p.w;
  gl_Position = p; vDist = mix(d0,d1,aCorner.x);
}`;

  const FS_LINE = `#version 300 es
precision highp float;
in float vKind; in float vDist; in float vIdx;
uniform vec4 uPal[6]; uniform float uAlpha, uDash, uFadeFrom, uFadeLen;
out vec4 o;
void main(){
  int k = int(vKind + .5);
  vec4 c = uPal[k];
  if (k == 0 && fract(vDist/uDash) > .58) discard;
  float a = c.a*uAlpha;
  if (uFadeLen > 0.) a *= clamp((vIdx - uFadeFrom)/uFadeLen, 0., 1.);
  o = vec4(c.rgb, a);
}`;

  function persp(fovy, asp, n, f) {
    const t = 1 / Math.tan(fovy / 2), m = new Float32Array(16);
    m[0] = t / asp; m[5] = t; m[10] = (f + n) / (n - f); m[11] = -1; m[14] = 2 * f * n / (n - f); return m;
  }
  function lookAt(e, c, up) {
    let fx = c[0] - e[0], fy = c[1] - e[1], fz = c[2] - e[2], l = Math.hypot(fx, fy, fz); fx /= l; fy /= l; fz /= l;
    let sx = fy * up[2] - fz * up[1], sy = fz * up[0] - fx * up[2], sz = fx * up[1] - fy * up[0]; l = Math.hypot(sx, sy, sz); sx /= l; sy /= l; sz /= l;
    const ux = sy * fz - sz * fy, uy = sz * fx - sx * fz, uz = sx * fy - sy * fx;
    return new Float32Array([sx, ux, -fx, 0, sy, uy, -fy, 0, sz, uz, -fz, 0,
      -(sx * e[0] + sy * e[1] + sz * e[2]), -(ux * e[0] + uy * e[1] + uz * e[2]), fx * e[0] + fy * e[1] + fz * e[2], 1]);
  }
  function mul(a, b) {
    const o = new Float32Array(16);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    return o;
  }

  function View(canvas) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false });
    if (!gl) throw new Error('WebGL 2 is not available in this browser.');
    this.gl = gl; this.canvas = canvas;
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    this.cam = { az: -0.5, el: 0.9, dist: 50, tx: 0, ty: 0, tz: 0, fov: 32 * Math.PI / 180 };
    this.bg = [0.14, 0.28, 0.44];
    this.pal = new Float32Array(24);
    this.light = (v => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; })([-0.5, 0.42, 0.72]);
    this.pStock = this._prog(VS_STOCK, FS_STOCK);
    this.pLit = this._prog(VS_LIT, FS_LIT);
    this.pLine = this._prog(VS_LINE, FS_LINE);

    // line quad (shared by every line instance)
    this.lineVAO = gl.createVertexArray(); gl.bindVertexArray(this.lineVAO);
    const q = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, q);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 0, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    for (let i = 1; i <= 3; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribDivisor(i, 1); }
    gl.bindVertexArray(null);
    this.pathBuf = gl.createBuffer(); this.hazBuf = gl.createBuffer(); this.curBuf = gl.createBuffer(); this.axisBuf = gl.createBuffer();
    this.curData = new Float32Array(9);
    this.nPath = 0; this.nHaz = 0;
    this.stock = null; this.sides = null; this.toolMesh = null; this.sim = null;
  }

  View.prototype._prog = function (vs, fs) {
    const gl = this.gl, p = gl.createProgram();
    const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const inf = gl.getActiveUniform(p, i); u[inf.name.replace('[0]', '')] = gl.getUniformLocation(p, inf.name); }
    return { p, u };
  };

  View.prototype._litMesh = function (verts, old) {
    const gl = this.gl;
    if (old) { gl.deleteBuffer(old.buf); gl.deleteVertexArray(old.vao); }
    const vao = gl.createVertexArray(), buf = gl.createBuffer();
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
    gl.bindVertexArray(null);
    return { vao, buf, count: verts.length / 6 };
  };

  /** Attach a simulation: allocates the height texture, surface mesh and side walls. */
  View.prototype.setSim = function (sim) {
    const gl = this.gl;
    if (this.stock) { gl.deleteTexture(this.stock.tex); gl.deleteBuffer(this.stock.vb); gl.deleteBuffer(this.stock.ib); gl.deleteVertexArray(this.stock.vao); }
    this.sim = sim;
    const tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R16F, sim.W, sim.H);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const MW = Math.min(sim.W, 720), MH = Math.min(sim.H, 720);
    const uv = new Float32Array((MW + 1) * (MH + 1) * 2), idx = new Uint32Array(MW * MH * 6);
    let k = 0;
    for (let j = 0; j <= MH; j++) for (let i = 0; i <= MW; i++) { uv[k++] = i / MW; uv[k++] = j / MH; }
    k = 0;
    for (let j = 0; j < MH; j++) for (let i = 0; i < MW; i++) {
      const a = j * (MW + 1) + i, b = a + 1, c = a + MW + 1, d = c + 1;
      idx[k++] = a; idx[k++] = b; idx[k++] = c; idx[k++] = b; idx[k++] = d; idx[k++] = c;
    }
    const vao = gl.createVertexArray(), vb = gl.createBuffer(), ib = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    this.stock = { tex, vao, vb, ib, count: idx.length };

    // side walls
    const x0 = sim.x0, y0 = sim.y0, x1 = x0 + sim.w, y1 = y0 + sim.h, zt = sim.surf, zb = sim.surf - sim.thick, v = [];
    const quad = (a, b, c, d, n) => { for (const p of [a, b, c, a, c, d]) v.push(p[0], p[1], p[2], n[0], n[1], n[2]); };
    quad([x0, y0, zb], [x1, y0, zb], [x1, y0, zt], [x0, y0, zt], [0, -1, 0]);
    quad([x1, y0, zb], [x1, y1, zb], [x1, y1, zt], [x1, y0, zt], [1, 0, 0]);
    quad([x1, y1, zb], [x0, y1, zb], [x0, y1, zt], [x1, y1, zt], [0, 1, 0]);
    quad([x0, y1, zb], [x0, y0, zb], [x0, y0, zt], [x0, y1, zt], [-1, 0, 0]);
    this.sides = this._litMesh(new Float32Array(v), this.sides);
    this.size = Math.max(sim.w, sim.h);

    // origin marker: X, Y, Z arrows at the work zero
    const L = this.size * 0.12, s = sim.surf;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.axisBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, s, L, 0, s, 2, 0, 0, 0, 0, s, 0, L, s, 3, 0, 0, 0, 0, s, 0, 0, s + L, 4, 0, 0]), gl.STATIC_DRAW);
    this._buildTool();
  };

  View.prototype._buildTool = function () {
    const T = this.sim.tool, R = T.R, pts = [];
    let h1;
    if (T.type === 0) { h1 = (R - T.tipR) / T.tan; pts.push([0, 0]); if (T.tipR > 0) pts.push([T.tipR, 0]); pts.push([R, h1]); }
    else if (T.type === 1) { h1 = 0; pts.push([0, 0], [R, 0]); }
    else { h1 = R; for (let k = 0; k <= 12; k++) { const a = k / 12 * Math.PI / 2; pts.push([R * Math.sin(a), R - R * Math.cos(a)]); } }
    const zf = h1 + Math.max(7 * R, this.size * 0.14), rc = R * 1.5 + this.size * 0.008, zc = zf + Math.max(3 * R, this.size * 0.07);
    pts.push([R, zf]);
    const cutterPts = pts.length;
    pts.push([rc * 0.8, zf], [rc, zf + rc * 0.2], [rc, zc], [0, zc]);
    const N = 48, v = [];
    let split = 0;
    for (let s = 0; s < pts.length - 1; s++) {
      if (s === cutterPts - 1) split = v.length / 6;
      const [r0, z0] = pts[s], [r1, z1] = pts[s + 1];
      let nr = z1 - z0, nz = -(r1 - r0); const l = Math.hypot(nr, nz) || 1; nr /= l; nz /= l;
      for (let k = 0; k < N; k++) {
        const a0 = k / N * 2 * Math.PI, a1 = (k + 1) / N * 2 * Math.PI, c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
        const A = [r0 * c0, r0 * s0, z0, nr * c0, nr * s0, nz], B = [r0 * c1, r0 * s1, z0, nr * c1, nr * s1, nz],
          C = [r1 * c1, r1 * s1, z1, nr * c1, nr * s1, nz], D = [r1 * c0, r1 * s0, z1, nr * c0, nr * s0, nz];
        v.push(...A, ...B, ...C, ...A, ...C, ...D);
      }
    }
    this.toolMesh = this._litMesh(new Float32Array(v), this.toolMesh);
    this.toolMesh.split = split;
  };

  /** Load every move of the program as a line instance. */
  View.prototype.setPath = function (P) {
    const gl = this.gl, n = P.n, d = new Float32Array(n * 9), hz = [];
    for (let i = 0; i < n; i++) {
      const o = i * 6, q = i * 9;
      for (let k = 0; k < 6; k++) d[q + k] = P.pos[o + k];
      const kd = P.dk[i] === 3 ? 1 : P.dk[i];
      d[q + 6] = kd; d[q + 7] = P.cum[i]; d[q + 8] = P.cum[i + 1];
      if (kd === 5) for (let k = 0; k < 9; k++) hz.push(d[q + k]);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pathBuf); gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.hazBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(hz), gl.STATIC_DRAW);
    this.pathData = d; this.nPath = n; this.nHaz = hz.length / 9;
  };

  View.prototype.upload = function () {
    const gl = this.gl, sim = this.sim, d = sim.dirty;
    if (d.i1 < d.i0 || d.j1 < d.j0) return;
    gl.bindTexture(gl.TEXTURE_2D, this.stock.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, sim.W); gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, d.i0); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, d.j0);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, d.i0, d.j0, d.i1 - d.i0 + 1, d.j1 - d.j0 + 1, gl.RED, gl.FLOAT, sim.hgt);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0); gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0); gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    sim.clearDirty();
  };

  View.prototype.resize = function () {
    const c = this.canvas, dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.round(c.clientWidth * dpr)), h = Math.max(2, Math.round(c.clientHeight * dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; return true; }
    return false;
  };

  View.prototype.fit = function () {
    if (!this.sim) return;
    const s = this.sim, c = this.cam, asp = this.canvas.width / this.canvas.height;
    c.tx = s.x0 + s.w / 2; c.ty = s.y0 + s.h / 2; c.tz = s.surf;
    const r = 0.5 * Math.hypot(s.w, s.h, s.thick);
    const half = Math.min(c.fov / 2, Math.atan(Math.tan(c.fov / 2) * asp));
    c.dist = r / Math.sin(half) * 1.04;
  };
  View.prototype.orbit = function (dx, dy) {
    const c = this.cam; c.az -= dx * 0.008; c.el = Math.min(1.5706, Math.max(0.03, c.el + dy * 0.008));
  };
  View.prototype.pan = function (dx, dy) {
    const c = this.cam, s = 2 * c.dist * Math.tan(c.fov / 2) / this.canvas.clientHeight;
    const ca = Math.cos(c.az), sa = Math.sin(c.az), se = Math.sin(c.el), ce = Math.cos(c.el);
    c.tx += (-ca * dx + -sa * se * dy) * s; c.ty += (-sa * dx + ca * se * dy) * s; c.tz += ce * dy * s;
  };
  View.prototype.zoom = function (f) {
    const c = this.cam, s = this.size || 20; c.dist = Math.min(s * 30, Math.max(s * 0.03, c.dist * f));
  };

  /** st: { pos:[x,y,z], seg, u, path:'trail'|'done'|'all'|'off', showTool, ghost, depth, material } */
  View.prototype.draw = function (st) {
    const gl = this.gl, w = this.canvas.width, h = this.canvas.height, c = this.cam;
    gl.viewport(0, 0, w, h);
    gl.clearColor(this.bg[0], this.bg[1], this.bg[2], 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!this.sim) return;
    const sim = this.sim, ce = Math.cos(c.el);
    const eye = [c.tx + c.dist * Math.sin(c.az) * ce, c.ty - c.dist * Math.cos(c.az) * ce, c.tz + c.dist * Math.sin(c.el)];
    const near = c.dist * 0.02, far = c.dist * 6 + this.size * 6;
    const VP = mul(persp(c.fov, w / h, near, far), lookAt(eye, [c.tx, c.ty, c.tz], [0, 0, 1]));
    const M = st.material;

    gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1);
    let p = this.pStock; gl.useProgram(p.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.stock.tex);
    gl.uniform1i(p.u.uH, 0); gl.uniformMatrix4fv(p.u.uVP, false, VP);
    gl.uniform4f(p.u.uRect, sim.x0, sim.y0, sim.w, sim.h); gl.uniform1f(p.u.uSurf, sim.surf);
    gl.uniform2f(p.u.uTexel, 1 / sim.W, 1 / sim.H); gl.uniform1f(p.u.uCell, sim.cell);
    gl.uniform1f(p.u.uCoat, M.coat); gl.uniform1f(p.u.uMaxD, sim.maxDepth); gl.uniform1f(p.u.uSpec, M.spec);
    gl.uniform1f(p.u.uGrain, M.grain ? 280 / this.size : 0);
    gl.uniform3fv(p.u.uEye, eye); gl.uniform3fv(p.u.uLight, this.light); gl.uniform3fv(p.u.uTop, M.top); gl.uniform3fv(p.u.uCut, M.cut);
    gl.uniform1i(p.u.uMode, st.depth ? 1 : 0);
    gl.bindVertexArray(this.stock.vao); gl.drawElements(gl.TRIANGLES, this.stock.count, gl.UNSIGNED_INT, 0);

    p = this.pLit; gl.useProgram(p.p);
    gl.uniformMatrix4fv(p.u.uVP, false, VP); gl.uniform3fv(p.u.uEye, eye); gl.uniform3fv(p.u.uLight, this.light);
    gl.uniform3f(p.u.uOffset, 0, 0, 0); gl.uniform1f(p.u.uSpec, 0.05);
    const sc = st.depth ? [0.62, 0.63, 0.64] : M.top;
    gl.uniform4f(p.u.uColor, sc[0] * 0.82, sc[1] * 0.82, sc[2] * 0.82, 1);
    gl.bindVertexArray(this.sides.vao); gl.drawArrays(gl.TRIANGLES, 0, this.sides.count);
    gl.disable(gl.POLYGON_OFFSET_FILL);

    // lines
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    const L = this.pLine; gl.useProgram(L.p);
    gl.uniformMatrix4fv(L.u.uVP, false, VP); gl.uniform2f(L.u.uView, w, h); gl.uniform1f(L.u.uNear, near);
    gl.uniform1f(L.u.uBias, 0.0008); gl.uniform4fv(L.u.uPal, this.pal); gl.uniform1f(L.u.uDash, this.size / 36);
    gl.bindVertexArray(this.lineVAO);
    const dpr = w / Math.max(1, this.canvas.clientWidth);
    const lines = (buf, first, count, width, alpha, fadeFrom, fadeLen) => {
      if (count <= 0) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      const off = first * 36;
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, off); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 36, off + 12); gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 36, off + 24);
      gl.uniform1f(L.u.uWidth, width * dpr); gl.uniform1f(L.u.uAlpha, alpha); gl.uniform1f(L.u.uBase, first);
      gl.uniform1f(L.u.uFadeFrom, fadeFrom || 0); gl.uniform1f(L.u.uFadeLen, fadeLen || 0);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    };
    gl.depthMask(false);
    lines(this.axisBuf, 0, 3, 2.2, 1);
    const seg = Math.min(st.seg, this.nPath);
    if (st.path !== 'off' && this.nPath) {
      if (st.path === 'all') { gl.disable(gl.DEPTH_TEST); lines(this.pathBuf, seg, this.nPath - seg, 1.2, 0.3); gl.enable(gl.DEPTH_TEST); }
      const K = 500, first = st.path === 'trail' ? Math.max(0, seg - K) : 0;
      lines(this.pathBuf, first, seg - first, 1.7, 1, st.path === 'trail' ? seg - K : 0, st.path === 'trail' ? K : 0);
      if (seg < this.nPath && st.u > 0) {       // the part of the current move already travelled
        const q = seg * 9, d = this.curData, src = this.pathData;
        d[0] = src[q]; d[1] = src[q + 1]; d[2] = src[q + 2]; d[3] = st.pos[0]; d[4] = st.pos[1]; d[5] = st.pos[2];
        d[6] = src[q + 6]; d[7] = src[q + 7]; d[8] = src[q + 7] + (src[q + 8] - src[q + 7]) * st.u;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.curBuf); gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW);
        lines(this.curBuf, 0, 1, 1.7, 1);
      }
    }
    if (this.nHaz) { gl.disable(gl.DEPTH_TEST); lines(this.hazBuf, 0, this.nHaz, 3.5, 1); gl.enable(gl.DEPTH_TEST); }
    gl.depthMask(true);

    // tool
    if (st.showTool && this.toolMesh) {
      p = this.pLit; gl.useProgram(p.p);
      gl.uniform3f(p.u.uOffset, st.pos[0], st.pos[1], st.pos[2]);
      const a = st.ghost ? 0.28 : 1;
      if (st.ghost) gl.depthMask(false); else gl.disable(gl.BLEND);
      gl.bindVertexArray(this.toolMesh.vao);
      gl.uniform1f(p.u.uSpec, 0.5); gl.uniform4f(p.u.uColor, 0.74, 0.76, 0.8, a);
      gl.drawArrays(gl.TRIANGLES, 0, this.toolMesh.split);
      gl.uniform1f(p.u.uSpec, 0.2); gl.uniform4f(p.u.uColor, 0.2, 0.22, 0.25, a);
      gl.drawArrays(gl.TRIANGLES, this.toolMesh.split, this.toolMesh.count - this.toolMesh.split);
      gl.depthMask(true);
    }
    gl.bindVertexArray(null);
  };

  root.StockView = View;
})(window);
