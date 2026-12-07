import * as THREE from 'three';
import { THEME } from './tiles.js';
import { buildRoundedMesh, drawRoundedPlan, insetRings, pointInRing } from './labround.js';
import { SHAPE_PRESETS, PRO_SHAPES } from './shapes.js';

// Labyrinth mode: a classic tilt-maze with thin, tall walls on a fine grid,
// generated from a seed. Square or circular, with optional loops and trap
// holes beside the solution path.
//
// Pipeline:
//   graph    — cells + neighbour lists (square grid or polar rings)
//   carve    — spanning tree (winding DFS or branchy Prim) + optional loops
//   layout   — a rectilinear block grid (u × v) where each block is a wall,
//              floor, goal pocket or hole. Square mazes use x × z; circular
//              mazes use angle-segment × radius bands, so both share one mesher.
//   mesh     — blocks extruded to their heights; vertical faces only where
//              neighbouring blocks differ, split at every height present on
//              their corner lines, so the solid is closed and manifold.
// Units are millimetres.

export const LAB_DEFAULTS = {
  shape: 'rect',   // 'rect' | 'circle' | Pro outlines: 'heart' | 'hexagon' | 'star' | 'shield' | 'custom'
  shapePts: null,  // normalised outline for shape 'custom' (from an uploaded SVG)
  cols: 10,
  rows: 10,
  rings: 5,
  style: 'winding', // 'winding' (long corridors) | 'branchy' (many short dead ends)
  loops: 0,         // % of dead ends opened into loops (shortcuts)
  holes: 6,         // trap holes beside the solution path
  boardSize: 150,   // mm across the longest side; the ball is sized to make it fit
  marbleD: 10,      // derived from boardSize (see buildLabyrinth)
  wallH: 12,
  wallT: 2,
  floorT: 3,
  seed: 20261,
  corners: 'round', // 'round' (filleted walls, round caps) | 'sharp' (square blocks)
};

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const validPts = (pts) =>
  Array.isArray(pts) && pts.length >= 3 &&
  pts.every((p) => Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1]));

export function normalizeLab(lab) {
  const n = (v, d) => (Number.isFinite(+v) ? +v : d);
  const L = LAB_DEFAULTS;
  return {
    shape: lab.shape === 'circle' || (PRO_SHAPES.includes(lab.shape) && (lab.shape !== 'custom' || validPts(lab.shapePts)))
      ? lab.shape : 'rect',
    shapePts: validPts(lab.shapePts) ? lab.shapePts.slice(0, 400).map(([x, z]) => [clamp(+x, -1, 1), clamp(+z, -1, 1)]) : null,
    cols: Math.round(clamp(n(lab.cols, L.cols), 3, 40)),
    rows: Math.round(clamp(n(lab.rows, L.rows), 3, 40)),
    rings: Math.round(clamp(n(lab.rings, L.rings), 2, 20)),
    style: lab.style === 'branchy' ? 'branchy' : 'winding',
    loops: clamp(n(lab.loops, L.loops), 0, 60),
    holes: Math.round(clamp(n(lab.holes, L.holes), 0, 60)),
    boardSize: clamp(n(lab.boardSize, L.boardSize), 60, 300),
    marbleD: clamp(n(lab.marbleD, L.marbleD), 4, 30),
    wallH: clamp(n(lab.wallH, L.wallH), 3, 60),
    wallT: clamp(n(lab.wallT, L.wallT), 1.2, 8),
    floorT: clamp(n(lab.floorT, L.floorT), 1.6, 12),
    seed: Math.round(clamp(n(lab.seed, L.seed), 0, 2 ** 31 - 1)),
    corners: lab.corners === 'sharp' ? 'sharp' : 'round',
  };
}

// derived fabrication sizes
export function labSpec(lab) {
  const corridor = lab.marbleD + 2.4;          // marble + clearance
  const rimT = Math.max(lab.wallT, 4);          // sturdier outer frame
  const pocketD = Math.min(1.6, lab.floorT - 1.2); // goal recess depth
  return { corridor, rimT, pocketD, top: lab.floorT + lab.wallH };
}

function mulberry32(a) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── maze on a graph ──
// links[i] is the set of cells i has an open passage to.
function carve(nbrs, style, rng, root) {
  const n = nbrs.length;
  const links = Array.from({ length: n }, () => new Set());
  const seen = new Uint8Array(n);
  const join = (a, b) => { links[a].add(b); links[b].add(a); };
  seen[root] = 1;

  if (style === 'branchy') {
    // randomised Prim: grow from a random frontier edge each step
    const frontier = nbrs[root].map((b) => [root, b]);
    while (frontier.length) {
      const k = Math.floor(rng() * frontier.length);
      const [a, b] = frontier[k];
      frontier[k] = frontier[frontier.length - 1];
      frontier.pop();
      if (seen[b]) continue;
      seen[b] = 1;
      join(a, b);
      for (const c of nbrs[b]) if (!seen[c]) frontier.push([b, c]);
    }
  } else {
    // recursive backtracker: long, winding corridors
    const stack = [root];
    while (stack.length) {
      const a = stack[stack.length - 1];
      const open = nbrs[a].filter((b) => !seen[b]);
      if (!open.length) { stack.pop(); continue; }
      const b = open[Math.floor(rng() * open.length)];
      seen[b] = 1;
      join(a, b);
      stack.push(b);
    }
  }
  return links;
}

// open a share of dead ends into a neighbour, creating loops
function braid(nbrs, links, frac, rng, keep) {
  const ends = [];
  for (let i = 0; i < links.length; i++) if (links[i].size === 1 && !keep.has(i)) ends.push(i);
  for (let k = ends.length - 1; k > 0; k--) {
    const j = Math.floor(rng() * (k + 1));
    [ends[k], ends[j]] = [ends[j], ends[k]];
  }
  const count = Math.round(ends.length * frac);
  for (let k = 0; k < count; k++) {
    const a = ends[k];
    if (links[a].size !== 1) continue;
    const opts = nbrs[a].filter((b) => !links[a].has(b));
    if (!opts.length) continue;
    // prefer joining another dead end, so loops don't create wide plazas
    const pick = opts.find((b) => links[b].size === 1) ?? opts[Math.floor(rng() * opts.length)];
    links[a].add(pick);
    links[pick].add(a);
  }
}

function bfs(links, src) {
  const dist = new Int32Array(links.length).fill(-1);
  const prev = new Int32Array(links.length).fill(-1);
  const q = [src];
  dist[src] = 0;
  for (let h = 0; h < q.length; h++) {
    const a = q[h];
    for (const b of links[a]) {
      if (dist[b] >= 0) continue;
      dist[b] = dist[a] + 1;
      prev[b] = a;
      q.push(b);
    }
  }
  return { dist, prev };
}

// Trap holes go in cells off the solution path, nearest the path first —
// the marble must be steered past them, but they never block the way.
function placeHoles(links, onPath, start, goal, count, rng) {
  const near = [], far = [];
  for (let i = 0; i < links.length; i++) {
    if (onPath.has(i) || i === start || i === goal) continue;
    let touches = false;
    for (const b of links[i]) if (onPath.has(b)) touches = true;
    (touches ? near : far).push(i);
  }
  const shuffle = (a) => {
    for (let k = a.length - 1; k > 0; k--) {
      const j = Math.floor(rng() * (k + 1));
      [a[k], a[j]] = [a[j], a[k]];
    }
    return a;
  };
  const holes = new Set();
  for (const i of [...shuffle(near), ...shuffle(far)]) {
    if (holes.size >= count) break;
    // keep holes apart so walls between them stay solid ground
    let adjacent = false;
    for (const b of links[i]) if (holes.has(b)) adjacent = true;
    if (!adjacent) holes.add(i);
  }
  return holes;
}

// ── build the maze + its block layout ──
// The board is built to a fixed outer size (`boardSize`, mm across its longest
// side). Size grows in a straight line with the ball diameter, so two trial
// builds give the diameter that lands exactly on the target. The ball is
// kept between 4 and 30 mm: a board with very many (or very few) cells for
// its size ends up a little larger (or smaller) than asked — `fitMiss`.
export function buildLabyrinth(input) {
  const lab = normalizeLab(input);
  const span = (m) => { const s = buildAt({ ...lab, marbleD: m }).size; return Math.max(s.w, s.d); };
  const a = span(6), b = span(16);
  const exact = b > a ? 6 + ((lab.boardSize - a) * 10) / (b - a) : lab.marbleD;
  const marbleD = clamp(exact, 4, 30);
  const model = buildAt({ ...lab, marbleD });
  model.fitMiss = Math.abs(exact - marbleD) > 1e-6;
  return model;
}

function buildAt(input) {
  const lab = normalizeLab(input);
  const spec = labSpec(lab);
  const rng = mulberry32(lab.seed * 2654435761);
  if (lab.shape === 'circle') return buildCircle(lab, spec, rng);
  if (lab.shape === 'rect') return buildRect(lab, spec, rng);
  // an outline too small / thin to hold a maze falls back to a square board
  return buildMask(lab, spec, rng) ?? { ...buildRect(lab, spec, rng), shapeFailed: true };
}

// ── shaped board (Pro): a grid maze clipped to an outline ──
// Cells are squares of one pitch (corridor + wall). A cell is kept when it
// sits wholly inside the outline, a rim's width in from the edge; the maze
// is carved on the kept cells and the leftover margin between the stair-step
// cell region and the smooth outline is filled solid (see labround.js).
function buildMask(lab, spec, rng) {
  const C = lab.cols, R = lab.rows;
  const { corridor: w, rimT } = spec;
  const p = w + lab.wallT;
  const W = C * p + 2 * rimT, D = R * p + 2 * rimT;
  const pts = (lab.shape === 'custom' ? lab.shapePts : SHAPE_PRESETS[lab.shape]) ?? SHAPE_PRESETS.heart;
  const outline = pts.map(([x, z]) => [(x * W) / 2, (z * D) / 2]);
  const inner = insetRings(outline, rimT);
  if (!inner.length) return null;
  const inside = (pt) => inner.some((r) => pointInRing(pt, r));

  const x0 = (-C * p) / 2, z0 = (-R * p) / 2;
  const keep = new Uint8Array(C * R);
  for (let j = 0; j < R; j++) {
    for (let i = 0; i < C; i++) {
      const ax = x0 + i * p, az = z0 + j * p;
      let ok = true;
      for (const [fx, fz] of [[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]]) {
        if (!inside([ax + fx * p, az + fz * p])) { ok = false; break; }
      }
      keep[j * C + i] = ok ? 1 : 0;
    }
  }
  // keep only the largest connected patch, so every cell is reachable
  const comp = new Int32Array(C * R).fill(-1);
  let best = -1, bestSize = 0, nComp = 0;
  for (let s0 = 0; s0 < C * R; s0++) {
    if (!keep[s0] || comp[s0] >= 0) continue;
    const q = [s0];
    comp[s0] = nComp;
    for (let h = 0; h < q.length; h++) {
      const c = q[h], i = c % C, j = (c - i) / C;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= C || nj >= R) continue;
        const n = nj * C + ni;
        if (keep[n] && comp[n] < 0) { comp[n] = nComp; q.push(n); }
      }
    }
    if (q.length > bestSize) { bestSize = q.length; best = nComp; }
    nComp++;
  }
  if (bestSize < 4) return null;

  const cells = []; // id → [i, j]
  const idAt = new Int32Array(C * R).fill(-1);
  for (let c = 0; c < C * R; c++) {
    if (comp[c] !== best) continue;
    idAt[c] = cells.length;
    cells.push([c % C, Math.floor(c / C)]);
  }
  const at = (i, j) => (i < 0 || j < 0 || i >= C || j >= R ? -1 : idAt[j * C + i]);
  const nbrs = cells.map(([i, j]) =>
    [at(i - 1, j), at(i + 1, j), at(i, j - 1), at(i, j + 1)].filter((n) => n >= 0));

  const start = 0; // first kept cell in reading order (top-left-most)
  const m = finish(lab, nbrs, start, (links) => {
    const { dist } = bfs(links, start);
    let far = 0;
    for (let i = 0; i < dist.length; i++) if (dist[i] > dist[far]) far = i;
    return far;
  }, rng);

  return {
    lab, spec, shape: 'mask', ...m, start,
    mask: { outline, cells, at, p, x0, z0 },
    cellCenter: (c) => [x0 + (cells[c][0] + 0.5) * p, z0 + (cells[c][1] + 0.5) * p],
    size: { w: W, d: D },
    cells: cells.length,
  };
}

function finish(lab, nbrs, start, pickGoal, rng) {
  const links = carve(nbrs, lab.style, rng, start);
  braid(nbrs, links, lab.loops / 100, rng, new Set([start]));
  // pick the goal after loops are opened, so a shortcut can't shrink the route
  const goal = pickGoal(links);
  const { dist, prev } = bfs(links, start);
  const path = [];
  for (let a = goal; a >= 0; a = prev[a]) path.push(a);
  path.reverse();
  const onPath = new Set(path);
  const holes = placeHoles(links, onPath, start, goal, lab.holes, rng);
  let deadEnds = 0;
  for (const l of links) if (l.size === 1) deadEnds++;
  return { links, goal, path, holes, deadEnds, dist };
}

function buildRect(lab, spec, rng) {
  const W = lab.cols, H = lab.rows;
  const { corridor: w, rimT } = spec;
  const t = lab.wallT;
  const id = (x, y) => y * W + x;
  const nbrs = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const l = [];
      if (x > 0) l.push(id(x - 1, y));
      if (x < W - 1) l.push(id(x + 1, y));
      if (y > 0) l.push(id(x, y - 1));
      if (y < H - 1) l.push(id(x, y + 1));
      nbrs.push(l);
    }
  }
  const start = id(0, 0);
  // goal: the cell farthest from the start along the carved tree
  const m = finish(lab, nbrs, start, (links) => {
    const { dist } = bfs(links, start);
    let best = 0;
    for (let i = 0; i < dist.length; i++) if (dist[i] > dist[best]) best = i;
    return best;
  }, rng);

  // block grid: index 2k+1 = cell column/row k, even indices = walls / rim
  const breaks = (n) => {
    const b = [0];
    for (let i = 0; i <= 2 * n; i++) {
      const size = i === 0 || i === 2 * n ? rimT : i % 2 ? w : t;
      b.push(b[b.length - 1] + size);
    }
    return b;
  };
  const uB = breaks(W), vB = breaks(H);
  const totalW = uB[uB.length - 1], totalD = vB[vB.length - 1];

  const kind = (i, j) => {
    if (i === 0 || j === 0 || i === 2 * W || j === 2 * H) return 'wall';
    const oi = i % 2, oj = j % 2;
    if (!oi && !oj) return 'wall';
    if (oi && oj) {
      const c = id((i - 1) / 2, (j - 1) / 2);
      return c === m.goal ? 'pocket' : m.holes.has(c) ? 'hole' : 'floor';
    }
    const a = oi ? id((i - 1) / 2, j / 2 - 1) : id(i / 2 - 1, (j - 1) / 2);
    const b = oi ? id((i - 1) / 2, j / 2) : id(i / 2, (j - 1) / 2);
    return m.links[a].has(b) ? 'floor' : 'wall';
  };

  // fractional block coords → plan position, board centred on the origin
  const lerpB = (B, u) => {
    const k = clamp(Math.floor(u), 0, B.length - 2);
    return B[k] + (B[k + 1] - B[k]) * (u - k);
  };
  const plan = (u, v) => [lerpB(uB, u) - totalW / 2, lerpB(vB, v) - totalD / 2];
  const cellCenter = (c) => plan((c % W) * 2 + 1.5, Math.floor(c / W) * 2 + 1.5);

  return {
    lab, spec, shape: 'rect', ...m, start,
    grid: { uB, vB, periodic: false, kind, plan },
    cellCenter,
    size: { w: totalW, d: totalD },
    cells: W * H,
  };
}

function buildCircle(lab, spec, rng) {
  const R = lab.rings;
  const { corridor: w, rimT } = spec;
  const t = lab.wallT;

  // radial bands: centre goal disc, then (wall, corridor) per ring, then rim
  const rC = w * 0.8;
  const bands = [{ type: 'center', r0: 0, r1: rC }];
  let r = rC;
  for (let k = 1; k <= R; k++) {
    bands.push({ type: 'wall', k, r0: r, r1: r + t }); r += t;
    bands.push({ type: 'ring', k, r0: r, r1: r + w }); r += w;
  }
  bands.push({ type: 'rim', r0: r, r1: r + rimT });
  const rOut = r + rimT;

  // cells per ring: double whenever the cells would get too wide
  const counts = [1];
  const pitch = w + t;
  for (let k = 1; k <= R; k++) {
    const mid = (bands[2 * k].r0 + bands[2 * k].r1) / 2;
    if (k === 1) counts.push(Math.max(6, Math.round((2 * Math.PI * mid) / pitch)));
    else {
      const prev = counts[k - 1];
      counts.push((2 * Math.PI * mid) / (prev * 2) >= pitch ? prev * 2 : prev);
    }
  }
  const nOut = counts[R];
  const q = Math.max(6, Math.ceil((2 * Math.PI * rOut) / nOut / (t * 0.75)));
  const M = nOut * q; // angular segments, a multiple of every ring's count
  const dTh = (2 * Math.PI) / M;

  const offset = [0];
  for (let k = 1; k <= R; k++) offset.push(offset[k - 1] + (k === 1 ? 1 : counts[k - 1]));
  const id = (k, j) => (k === 0 ? 0 : offset[k] + j);
  const ringOf = [], idxOf = [];
  const nbrs = [[]];
  ringOf.push(0); idxOf.push(0);
  for (let k = 1; k <= R; k++) {
    for (let j = 0; j < counts[k]; j++) {
      const l = [];
      const n = counts[k];
      l.push(id(k, (j + 1) % n));
      if (n > 2) l.push(id(k, (j - 1 + n) % n));
      const parent = k === 1 ? 0 : id(k - 1, Math.floor((j * counts[k - 1]) / n));
      l.push(parent);
      if (k === 1) nbrs[0].push(id(k, j)); // deeper parents list children themselves
      if (k < R) {
        const ratio = counts[k + 1] / n;
        for (let c = 0; c < ratio; c++) l.push(id(k + 1, j * ratio + c));
      }
      nbrs.push(l);
      ringOf.push(k); idxOf.push(j);
    }
  }
  const start = id(R, Math.floor(rng() * counts[R]));
  const m = finish(lab, nbrs, start, () => 0, rng);

  const vB = [bands[0].r0, ...bands.map((b) => b.r1)];
  const uB = Array.from({ length: M + 1 }, (_, i) => i);
  const kwOf = (rad) => Math.max(1, Math.round(t / (rad * dTh)));

  const kind = (s, iv) => {
    const band = bands[iv];
    if (band.type === 'center') return 'pocket';
    if (band.type === 'rim') return 'wall';
    const k = band.k;
    const span = M / counts[k];
    const j = Math.floor(s / span);
    const local = s - j * span;
    const cell = id(k, j);
    const mid = (band.r0 + band.r1) / 2;
    if (band.type === 'ring') {
      // radial walls straddle each cell boundary
      const kw = kwOf(mid), h0 = Math.floor(kw / 2);
      const n = counts[k];
      if (local < kw - h0 && !m.links[cell].has(id(k, (j - 1 + n) % n))) return 'wall';
      if (local >= span - h0 && !m.links[cell].has(id(k, (j + 1) % n))) return 'wall';
      if (m.holes.has(cell)) {
        const ho = Math.max(1, Math.round(w / (mid * dTh)));
        if (Math.abs(local + 0.5 - span / 2) < ho / 2) return 'hole';
      }
      return 'floor';
    }
    // wall band between ring k-1 (or the centre) and ring k: one doorway,
    // corridor-wide, centred on the ring-k cell when it links inward
    const parent = k === 1 ? 0 : id(k - 1, Math.floor((j * counts[k - 1]) / counts[k]));
    if (!m.links[cell].has(parent)) return 'wall';
    const kwIn = k === 1 ? 0 : kwOf((bands[2 * k - 2].r0 + bands[2 * k - 2].r1) / 2);
    const ow = clamp(Math.round(w / (band.r0 * dTh)), 1, Math.max(1, span - Math.max(kwOf(mid), kwIn) - 1));
    return Math.abs(local + 0.5 - span / 2) < ow / 2 ? 'floor' : 'wall';
  };

  const plan = (u, v) => {
    const k = clamp(Math.floor(v), 0, vB.length - 2);
    const rad = vB[k] + (vB[k + 1] - vB[k]) * (v - k);
    const th = u * dTh;
    return [rad * Math.cos(th), rad * Math.sin(th)];
  };
  const cellCenter = (c) => {
    if (c === 0) return [0, 0];
    const k = ringOf[c], span = M / counts[k];
    return plan((idxOf[c] + 0.5) * span, 2 * k + 0.5);
  };

  return {
    lab, spec, shape: 'circle', ...m, start,
    grid: { uB, vB, periodic: true, kind, plan, bands, M, counts },
    cellCenter,
    size: { w: rOut * 2, d: rOut * 2 },
    cells: nbrs.length,
  };
}

// ── mesh ──
export function buildLabyrinthMesh(model) {
  const { lab, spec, grid } = model;
  const rb = lab.marbleD / 2;
  const [sx, sz] = model.cellCenter(model.start);
  const marble = { x: sx, y: lab.floorT + rb, z: sz, r: rb };
  if (lab.corners === 'round' || model.shape === 'mask') {
    return { geometry: buildRoundedMesh(model), marble, stats: { height: lab.floorT + lab.wallH } };
  }

  const { uB, vB, periodic, kind, plan } = grid;
  const nu = uB.length - 1, nv = vB.length - 1;
  const H = {
    wall: lab.floorT + lab.wallH,
    floor: lab.floorT,
    pocket: lab.floorT - spec.pocketD,
  };

  // per-block height (null = hole / outside) and kind, cached
  const kinds = new Array(nu * nv);
  for (let iv = 0; iv < nv; iv++) for (let iu = 0; iu < nu; iu++) kinds[iv * nu + iu] = kind(iu, iv);
  const kindAt = (iu, iv) => {
    if (iv < 0 || iv >= nv) return null;
    if (periodic) iu = ((iu % nu) + nu) % nu;
    else if (iu < 0 || iu >= nu) return null;
    const k = kinds[iv * nu + iu];
    return k === 'hole' ? null : k;
  };
  const hOf = (k) => (k ? H[k] : 0);

  const positions = [];
  const vmap = new Map();
  const vert = (u, v, y) => {
    const [x, z] = plan(u, v);
    const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let i = vmap.get(key);
    if (i === undefined) {
      i = positions.length / 3;
      positions.push(x, y, z);
      vmap.set(key, i);
    }
    return i;
  };
  const P = (v, a) => positions[v * 3 + a];
  const bodyIdx = [], floorIdx = [];
  const emitFacing = (a, b, c, want, floor) => {
    if (a === b || b === c || a === c) return;
    const ux = P(b, 0) - P(a, 0), uy = P(b, 1) - P(a, 1), uz = P(b, 2) - P(a, 2);
    const wx = P(c, 0) - P(a, 0), wy = P(c, 1) - P(a, 1), wz = P(c, 2) - P(a, 2);
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const out = floor ? floorIdx : bodyIdx;
    if (nx * want[0] + ny * want[1] + nz * want[2] < 0) out.push(a, c, b);
    else out.push(a, b, c);
  };

  // heights present on the vertical line at lattice point (iu, iv)
  const columnAt = (iu, iv) => {
    const hs = new Set();
    let solid = false;
    for (const [du, dv] of [[-1, -1], [0, -1], [-1, 0], [0, 0]]) {
      const k = kindAt(iu + du, iv + dv);
      if (k) { solid = true; hs.add(H[k]); }
    }
    if (solid) hs.add(0);
    return [...hs].sort((a, b) => a - b);
  };

  const up = [0, 1, 0], down = [0, -1, 0];
  for (let iv = 0; iv < nv; iv++) {
    for (let iu = 0; iu < nu; iu++) {
      const k = kindAt(iu, iv);
      if (!k) continue;
      const h = H[k], isFloor = k !== 'wall';
      const a = vert(iu, iv, h), b = vert(iu + 1, iv, h), c = vert(iu + 1, iv + 1, h), d = vert(iu, iv + 1, h);
      emitFacing(a, b, c, up, isFloor);
      emitFacing(a, c, d, up, isFloor);
      const a0 = vert(iu, iv, 0), b0 = vert(iu + 1, iv, 0), c0 = vert(iu + 1, iv + 1, 0), d0 = vert(iu, iv + 1, 0);
      emitFacing(a0, b0, c0, down, false);
      emitFacing(a0, c0, d0, down, false);
    }
  }

  // vertical face on the lattice edge p→q between blocks A and B
  const side = (pu, pv, qu, qv, A, B, cA, cB) => {
    const hA = hOf(A), hB = hOf(B);
    if (Math.abs(hA - hB) < 1e-9) return;
    const lo = Math.min(hA, hB), hi = Math.max(hA, hB);
    const chain = (u, v) => [lo, ...columnAt(u, v).filter((h) => h > lo + 1e-9 && h < hi - 1e-9), hi];
    const Pc = chain(pu, pv), Qc = chain(qu, qv);
    // faces point from the taller block toward the lower one
    const [hx, hz] = plan(...(hA > hB ? cA : cB));
    const [mx, mz] = plan((pu + qu) / 2, (pv + qv) / 2);
    const want = [mx - hx, 0, mz - hz];
    const floor = A && B && A !== 'wall' && B !== 'wall';
    let i = 0, j = 0;
    while (i < Pc.length - 1 || j < Qc.length - 1) {
      const advP = j >= Qc.length - 1 || (i < Pc.length - 1 && Pc[i + 1] <= Qc[j + 1]);
      if (advP) { emitFacing(vert(pu, pv, Pc[i]), vert(qu, qv, Qc[j]), vert(pu, pv, Pc[i + 1]), want, floor); i++; }
      else { emitFacing(vert(pu, pv, Pc[i]), vert(qu, qv, Qc[j]), vert(qu, qv, Qc[j + 1]), want, floor); j++; }
    }
  };
  // edges between u-neighbours (lines of constant u)
  for (let iv = 0; iv < nv; iv++) {
    for (let iu = 0; iu <= (periodic ? nu - 1 : nu); iu++) {
      side(iu, iv, iu, iv + 1, kindAt(iu - 1, iv), kindAt(iu, iv), [iu - 0.5, iv + 0.5], [iu + 0.5, iv + 0.5]);
    }
  }
  // edges between v-neighbours (lines of constant v)
  for (let iv = 0; iv <= nv; iv++) {
    for (let iu = 0; iu < nu; iu++) {
      side(iu, iv, iu + 1, iv, kindAt(iu, iv - 1), kindAt(iu, iv), [iu + 0.5, iv - 0.5], [iu + 0.5, iv + 0.5]);
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(bodyIdx.concat(floorIdx));
  geometry.addGroup(0, bodyIdx.length, 0);
  geometry.addGroup(bodyIdx.length, floorIdx.length, 1);
  geometry.computeVertexNormals();

  return { geometry, marble, stats: { height: H.wall } };
}

// ── 2D preview ──
const rgb = (a) => `rgb(${a[0]}, ${a[1]}, ${a[2]})`;
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

export function drawLabyrinth(ctx, model, box, opts = {}) {
  const { size } = model;
  const grid = model.grid ?? {}; // shaped boards have outlines, not a block grid
  const { uB = [], vB = [], kind, periodic } = grid;
  const nu = uB.length - 1, nv = vB.length - 1;
  const scale = Math.min(box.w / size.w, box.h / size.d);
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const colors = {
    wall: rgb(THEME.base),
    floor: rgb(THEME.channel),
    pocket: rgb(mix(THEME.channel, [20, 30, 26], 0.18)),
    hole: '#1d2622',
  };

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(scale, scale);
  if (model.lab.corners === 'round' || model.shape === 'mask') {
    drawRoundedPlan(ctx, model, colors);
  } else if (!periodic) {
    for (let iv = 0; iv < nv; iv++) {
      for (let iu = 0; iu < nu; iu++) {
        ctx.fillStyle = colors[kind(iu, iv)];
        const [x0, z0] = grid.plan(iu, iv), [x1, z1] = grid.plan(iu + 1, iv + 1);
        // half-pixel overdraw hides hairline seams between blocks
        const pad = 0.5 / scale;
        ctx.fillRect(x0, z0, x1 - x0 + pad, z1 - z0 + pad);
      }
    }
  } else {
    const dTh = (2 * Math.PI) / grid.M;
    for (let iv = 0; iv < nv; iv++) {
      const r0 = vB[iv], r1 = vB[iv + 1];
      let s = 0;
      while (s < nu) {
        const k = kind(s, iv);
        let e = s + 1;
        while (e < nu && kind(e, iv) === k) e++;
        ctx.fillStyle = colors[k];
        ctx.beginPath();
        ctx.arc(0, 0, r1 + 0.05, s * dTh, e * dTh + 0.002);
        if (r0 > 0) ctx.arc(0, 0, Math.max(0, r0 - 0.05), e * dTh + 0.002, s * dTh, true);
        else ctx.lineTo(0, 0);
        ctx.closePath();
        ctx.fill();
        s = e;
      }
    }
  }

  if (opts.solution && model.path.length > 1) {
    ctx.strokeStyle = 'rgba(232, 80, 47, 0.85)';
    ctx.lineWidth = Math.max(1.2, model.spec.corridor * 0.18);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.setLineDash([model.spec.corridor * 0.35, model.spec.corridor * 0.3]);
    ctx.beginPath();
    model.path.forEach((c, i) => {
      const [x, z] = model.cellCenter(c);
      if (i) ctx.lineTo(x, z); else ctx.moveTo(x, z);
    });
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // marble at the start, ring on the goal
  const [sx, sz] = model.cellCenter(model.start);
  const rb = model.lab.marbleD / 2;
  ctx.fillStyle = '#f7f4ee';
  ctx.strokeStyle = 'rgba(20, 30, 26, 0.55)';
  ctx.lineWidth = 0.6;
  ctx.beginPath();
  ctx.arc(sx, sz, rb, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  const [gx, gz] = model.cellCenter(model.goal);
  ctx.strokeStyle = 'rgba(232, 80, 47, 0.9)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(gx, gz, rb * 0.75, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();
}
