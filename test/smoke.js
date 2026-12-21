// Smoke test: parse the sample, cut it, and check the figures that matter.
const fs = require('fs'), path = require('path'), assert = require('assert');
const root = path.join(__dirname, '..');
require(path.join(root, 'src/parser.js'));
require(path.join(root, 'src/sim.js'));

const P = GCode.parse(fs.readFileSync(path.join(root, 'sample-gcode.txt'), 'utf8'));
GCode.analyse(P, 1500, 0);
const s = P.stats, tool = GCode.detectTool(P);
assert.strictEqual(P.n, 32285, 'move count');
assert.strictEqual(s.hazards, 0, 'no rapids below the surface');
assert.strictEqual(s.lowRapid, 3, 'sideways rapids at Z+3');
assert.ok(Math.abs(s.minZ + 1.368) < 1e-4, 'deepest cut');
assert.deepStrictEqual(P.ops.map(o => o.name), ['Engrave6', 'Engrave finishing']);
assert.strictEqual(tool.type, 'vbit'); assert.strictEqual(tool.angle, 60); assert.strictEqual(tool.dia, 2);

const sim = new StockSim(P, { toolType: tool.type, toolDia: tool.dia, toolAngle: tool.angle, tipDia: 0, surfZ: 0, margin: 1.2, detail: 'draft' });
sim.advance(P.n, 0, 1e9);
const end = Float32Array.from(sim.hgt);
let min = 0; for (const v of end) if (v < min) min = v;
assert.ok(min < -1.3 && min >= -1.369, 'stock depth matches the program');
sim.advance(12000, 0.5, 1e9); sim.advance(P.n, 0, 1e9);            // scrub back, then replay
let diff = 0; for (let i = 0; i < end.length; i++) diff = Math.max(diff, Math.abs(end[i] - sim.hgt[i]));
assert.ok(diff < 1e-3, 'replay after scrubbing gives the same stock');

// lettering sample: same tool and depth as the first, and safe rapids
const L = GCode.parse(fs.readFileSync(path.join(root, 'sample-g-code-lettering.txt'), 'utf8')), lt = GCode.detectTool(L);
GCode.analyse(L, 1500, 0);
assert.deepStrictEqual(lt, tool, 'lettering uses the same tool');
assert.strictEqual(L.stats.minZ, s.minZ, 'lettering has the same deepest cut');
assert.ok(L.stats.hazards === 0 && L.stats.dry === 0 && L.stats.lowRapid === 3, 'lettering rapids and spindle');

// arcs: a full circle of radius 5 by IJ, and the same half circle by R
const A = GCode.parse('G21 G90\nG0 X5 Y0 Z1\nG1 Z-0.2 F100\nG2 X5 Y0 I-5 J0\nG3 X-5 Y0 R5\nM30');
GCode.analyse(A, 1500, 0);
assert.ok(Math.abs(A.stats.cutLen - (1.2 + 10 * Math.PI + 5 * Math.PI)) < 0.03, 'arc length');

console.log('ok:', P.n, 'moves,', (s.cutLen / 1000).toFixed(2), 'm feed,', (P.total / 60).toFixed(1), 'min, deepest', s.minZ.toFixed(3));
