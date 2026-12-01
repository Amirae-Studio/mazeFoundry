import { connsOf, DIRS } from './tiles.js';

// Handle / grip placement. Handles attach to flat outer walls of the board —
// a run of edge tiles that share the same outermost row/column AND have no
// channel opening on that side (so a handle never blocks a groove or covers a
// border notch). Shared by the 2D editor (dashed preview) and the mesh builder.
// All output dimensions are in board mm coordinates.

export const GRIP = { ext: 30, spanMax: 60, cornerR: 10 };   // side tabs (≤ 2 tiles)
export const PADDLE = { len: 48, width: 34, cornerR: 14 };   // south stem
export const CUSTOM = { ext: 30, spanRatio: 0.8, cornerR: 9, cylR: 13, sphereR: 14 }; // user-placed

const DIR_IDX = { N: 0, E: 1, S: 2, W: 3 };

// every outer-wall edge (occupied cell ↔ empty neighbour) — used by the
// custom-handle placement markers and validity checks
export function boundaryEdges(cells) {
  const out = [];
  for (const k of cells.keys()) {
    const [c, r] = k.split(',').map(Number);
    for (let d = 0; d < 4; d++) {
      if (!cells.has(`${c + DIRS[d][0]},${r + DIRS[d][1]}`)) out.push({ c, r, d });
    }
  }
  return out;
}

// Convex corners of the board silhouette — lattice points touched by exactly
// one occupied cell. Used for the rounded-edges option (mesh + 2D preview).
// Returns lattice coords (cell units) plus the inward direction and owner cell.
export function convexCorners(cells) {
  const occ = (c, r) => cells.has(`${c},${r}`);
  const seen = new Set();
  const out = [];
  for (const k of cells.keys()) {
    const [c, r] = k.split(',').map(Number);
    for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const X = c + dx, Z = r + dz;
      const key = `${X},${Z}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const owners = [[X - 1, Z - 1], [X, Z - 1], [X - 1, Z], [X, Z]].filter(([a, b]) => occ(a, b));
      if (owners.length !== 1) continue;
      const [oc, or] = owners[0];
      out.push({ X, Z, sx: oc === X ? 1 : -1, sz: or === Z ? 1 : -1, c: oc, r: or });
    }
  }
  return out;
}

export function computeHandles(cells, mode, cellMM) {
  if (!mode || mode === 'none' || cells.size === 0) return [];
  const coords = [...cells.keys()].map((k) => k.split(',').map(Number));
  const minC = Math.min(...coords.map((p) => p[0]));
  const maxC = Math.max(...coords.map((p) => p[0]));
  const minR = Math.min(...coords.map((p) => p[1]));
  const maxR = Math.max(...coords.map((p) => p[1]));

  if (mode === 'grips') {
    const out = [];
    const w = sideRun(cells, coords, 'W', minR, maxR, cellMM);
    const e = sideRun(cells, coords, 'E', minR, maxR, cellMM);
    if (w) out.push(w);
    if (e) out.push(e);
    return out;
  }

  if (mode === 'paddle') {
    const p = southRun(cells, coords, minC, maxC, cellMM);
    return p ? [p] : [];
  }

  return [];
}

// candidate items along one axis → best contiguous run of equal attach values
function bestRun(items, centerPos) {
  let best = null;
  let run = [];
  const flush = () => {
    if (!run.length) return;
    const len = Math.min(run.length, 2); // grips never span more than 2 tiles
    const mid = (run[0].pos + run[run.length - 1].pos + 1) / 2;
    const score = len * 100 - Math.abs(mid - centerPos);
    if (!best || score > best.score) best = { run: [...run], score };
    run = [];
  };
  for (const it of items) {
    if (!it.ok) { flush(); continue; }
    if (run.length && (it.pos !== run[run.length - 1].pos + 1 || it.attach !== run[0].attach)) flush();
    run.push(it);
  }
  flush();
  return best ? best.run : null;
}

function sideRun(cells, coords, side, minR, maxR, cellMM) {
  const west = side === 'W';
  const items = [];
  for (let r = minR; r <= maxR; r++) {
    const cols = coords.filter((p) => p[1] === r).map((p) => p[0]);
    if (!cols.length) continue;
    const m = west ? Math.min(...cols) : Math.max(...cols);
    const tile = cells.get(`${m},${r}`);
    const open = connsOf(tile.type, tile.rot)[west ? DIR_IDX.W : DIR_IDX.E];
    items.push({ pos: r, attach: m, ok: !open });
  }
  const run = bestRun(items, (minR + maxR + 1) / 2);
  if (!run) return null;
  const runLen = run[run.length - 1].pos - run[0].pos + 1;
  // span is capped at 2 tiles; end margin keeps grips clear of rounded corners
  const effLen = Math.min(runLen, 2);
  const span = Math.min(GRIP.spanMax, Math.max(24, effLen * cellMM - 16), effLen * cellMM - 6);
  return {
    kind: 'grip',
    side,
    x: (run[0].attach + (west ? 0 : 1)) * cellMM,
    zc: ((run[0].pos + run[run.length - 1].pos + 1) / 2) * cellMM,
    span,
  };
}

function southRun(cells, coords, minC, maxC, cellMM) {
  const items = [];
  for (let c = minC; c <= maxC; c++) {
    const rows = coords.filter((p) => p[0] === c).map((p) => p[1]);
    if (!rows.length) continue;
    const m = Math.max(...rows);
    const tile = cells.get(`${c},${m}`);
    items.push({ pos: c, attach: m, ok: !connsOf(tile.type, tile.rot)[DIR_IDX.S] });
  }
  const run = bestRun(items, (minC + maxC + 1) / 2);
  if (!run) return null;
  const x0 = run[0].pos * cellMM;
  const x1 = (run[run.length - 1].pos + 1) * cellMM;
  const width = Math.min(PADDLE.width, x1 - x0 - 6);
  const boardMid = ((minC + maxC + 1) / 2) * cellMM;
  const xc = Math.max(x0 + width / 2 + 3, Math.min(x1 - width / 2 - 3, boardMid));
  return {
    kind: 'paddle',
    z: (run[0].attach + 1) * cellMM,
    xc,
    width,
  };
}
