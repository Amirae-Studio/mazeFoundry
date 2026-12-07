import * as THREE from 'three';
import ClipperLib from 'clipper-lib';

// Rounded-corner labyrinth walls.
//
// The block mesher in labyrinth.js can only make square corners. For the
// "Rounded" style the walls are rebuilt as real 2D outlines instead:
//   1. every wall is its centreline, offset by half the wall thickness with
//      round caps and round joins (rounded wall ends + outer corners)
//   2. plus the rim (closed centreline offset by half the rim thickness)
//   3. a morphological closing (grow, then shrink) fillets the inside corners
//   4. trap holes and the goal pocket are circles placed clear of the walls
// The outline is then extruded into ONE closed, manifold solid: wall tops,
// floor top, pocket, through-holes, sides and bottom all share their edges.
//
// Coordinates follow the model's plan(): (x, z) in mm, board centred on 0.

const SCALE = 1000; // clipper works on integers: µm
const C = ClipperLib;

const toPath = (pts) => pts.map(([x, z]) => ({ X: Math.round(x * SCALE), Y: Math.round(z * SCALE) }));
const fromPath = (path) => path.map((p) => [p.X / SCALE, p.Y / SCALE]);

function offset(paths, delta, joinType, endType) {
  const co = new C.ClipperOffset(2, 0.02 * SCALE);
  co.AddPaths(paths, joinType, endType);
  const out = new C.Paths();
  co.Execute(out, delta * SCALE);
  return out;
}

function offsetTree(paths, delta) {
  const co = new C.ClipperOffset(2, 0.02 * SCALE);
  co.AddPaths(paths, C.JoinType.jtRound, C.EndType.etClosedPolygon);
  const tree = new C.PolyTree();
  co.Execute(tree, delta * SCALE);
  return tree;
}

function union(a, b) {
  const c = new C.Clipper();
  c.AddPaths(a, C.PolyType.ptSubject, true);
  c.AddPaths(b, C.PolyType.ptClip, true);
  const out = new C.Paths();
  c.Execute(C.ClipType.ctUnion, out, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
  return out;
}

// polyline points along an arc, fine enough that the facets don't show
function arcPts(r, a0, a1) {
  const step = Math.min(3, Math.sqrt(0.16 * r)) / r; // ~0.02 mm sagitta, ≤ 3 mm chords
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / step));
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    pts.push([r * Math.cos(a), r * Math.sin(a)]);
  }
  return pts;
}

// ── wall centrelines from the maze graph ──
function rectCentrelines(model) {
  const { lab, grid } = model;
  const W = lab.cols, H = lab.rows;
  const { uB, vB } = grid;
  const totalW = uB[uB.length - 1], totalD = vB[vB.length - 1];
  // wall / rim block 2i spans uB[2i]..uB[2i+1]; its centreline is the middle
  const xs = Array.from({ length: W + 1 }, (_, i) => (uB[2 * i] + uB[2 * i + 1]) / 2 - totalW / 2);
  const zs = Array.from({ length: H + 1 }, (_, j) => (vB[2 * j] + vB[2 * j + 1]) / 2 - totalD / 2);
  const id = (x, y) => y * W + x;
  const linked = (a, b) => model.links[a].has(b);

  const open = [];
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W - 1; x++) {
      if (!linked(id(x, y), id(x + 1, y))) open.push([[xs[x + 1], zs[y]], [xs[x + 1], zs[y + 1]]]);
    }
  }
  for (let y = 0; y < H - 1; y++) {
    for (let x = 0; x < W; x++) {
      if (!linked(id(x, y), id(x, y + 1))) open.push([[xs[x], zs[y + 1]], [xs[x + 1], zs[y + 1]]]);
    }
  }
  const rim = [[xs[0], zs[0]], [xs[W], zs[0]], [xs[W], zs[H]], [xs[0], zs[H]]];
  return { open, rim };
}

function circleCentrelines(model) {
  const { lab, spec, grid } = model;
  const { bands } = grid;
  const R = lab.rings;
  const t = lab.wallT, w = spec.corridor;
  const counts = grid.counts; // cells per ring, index 0 = centre
  const offset = [0];
  for (let k = 1; k <= R; k++) offset.push(offset[k - 1] + (k === 1 ? 1 : counts[k - 1]));
  const id = (k, j) => (k === 0 ? 0 : offset[k] + j);
  const mid = (b) => (b.r0 + b.r1) / 2;
  const wallR = (k) => mid(bands[2 * k - 1]); // wall band between ring k-1 and ring k
  const rimR = mid(bands[bands.length - 1]);

  const open = [];
  for (let k = 1; k <= R; k++) {
    const n = counts[k];
    const da = (2 * Math.PI) / n;
    const rw = wallR(k);
    for (let j = 0; j < n; j++) {
      const a0 = j * da, a1 = (j + 1) * da;
      const cell = id(k, j);
      const parent = k === 1 ? 0 : id(k - 1, Math.floor((j * counts[k - 1]) / n));
      if (!model.links[cell].has(parent)) {
        open.push(arcPts(rw, a0, a1));
      } else {
        // corridor-wide doorway; the round caps eat t/2 on each side
        const half = Math.min((w / 2 + t / 2) / rw, da / 2 - 1e-3);
        const am = (a0 + a1) / 2;
        if (am - half > a0 + 1e-6) open.push(arcPts(rw, a0, am - half));
        if (a1 > am + half + 1e-6) open.push(arcPts(rw, am + half, a1));
      }
      // radial wall between cell j and j+1 of this ring
      const next = id(k, (j + 1) % n);
      if (n > 1 && !model.links[cell].has(next)) {
        const rOut = k < R ? wallR(k + 1) : rimR;
        open.push([[rw * Math.cos(a1), rw * Math.sin(a1)], [rOut * Math.cos(a1), rOut * Math.sin(a1)]]);
      }
    }
  }
  const rim = arcPts(rimR, 0, 2 * Math.PI).slice(0, -1);
  return { open, rim };
}

// shaped board: walls between unlinked cells + around the kept-cell region,
// and the cell squares themselves (the open floor area before walls)
function maskCentrelines(model) {
  const { cells, at, p, x0, z0 } = model.mask;
  const open = [], squares = [];
  cells.forEach(([i, j], a) => {
    const ax = x0 + i * p, az = z0 + j * p, bx = ax + p, bz = az + p;
    squares.push([[ax, az], [bx, az], [bx, bz], [ax, bz]]);
    const right = at(i + 1, j), down = at(i, j + 1);
    if (right < 0 || !model.links[a].has(right)) open.push([[bx, az], [bx, bz]]);
    if (down < 0 || !model.links[a].has(down)) open.push([[ax, bz], [bx, bz]]);
    if (at(i - 1, j) < 0) open.push([[ax, az], [ax, bz]]);
    if (at(i, j - 1) < 0) open.push([[ax, az], [bx, az]]);
  });
  return { open, squares };
}

function boolTree(type, subject, clip) {
  const c = new C.Clipper();
  c.AddPaths(subject, C.PolyType.ptSubject, true);
  if (clip) c.AddPaths(clip, C.PolyType.ptClip, true);
  const tree = new C.PolyTree();
  c.Execute(type, tree, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
  return tree;
}
const treePaths = (tree) => C.Clipper.PolyTreeToPaths(tree);

// an outline shrunk by `d` mm → rings (used to decide which cells fit)
export function insetRings(outline, d) {
  return offset([toPath(outline)], -d, C.JoinType.jtRound, C.EndType.etClosedPolygon).map(fromPath);
}

// The triangulator (earcut) silently drops vertices that sit exactly on a
// straight line; the side walls would still use them and leave a T-junction.
// Drop them up front, with earcut's own test, so both agree.
export function dropCollinear(ring) {
  let pts = ring;
  for (let again = true; again && pts.length > 3;) {
    again = false;
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const p = out.length ? out[out.length - 1] : pts[pts.length - 1];
      const q = pts[i], r = pts[(i + 1) % pts.length];
      const same = q[0] === p[0] && q[1] === p[1];
      if (same || (q[1] - p[1]) * (r[0] - q[0]) - (q[0] - p[0]) * (r[1] - q[1]) === 0) again = true;
      else out.push(q);
    }
    pts = out;
  }
  return pts;
}

// ── outline ──
const ringArea = (r) => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const [x0, z0] = r[i], [x1, z1] = r[(i + 1) % r.length];
    a += x0 * z1 - x1 * z0;
  }
  return a / 2;
};

export function pointInRing([px, pz], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if ((zi > pz) !== (zj > pz) && px < ((xj - xi) * (pz - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

function distToRings([px, pz], rings) {
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % ring.length];
      const dx = bx - ax, dz = bz - az;
      const L = dx * dx + dz * dz;
      const t = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / L)) : 0;
      best = Math.min(best, Math.hypot(px - (ax + t * dx), pz - (az + t * dz)));
    }
  }
  return best;
}

function circlePts([cx, cz], r) {
  const n = Math.max(24, Math.ceil((2 * Math.PI * r) / 0.8));
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return [cx + r * Math.cos(a), cz + r * Math.sin(a)];
  });
}

// Returns { walls: [{ outer, holes, depth }], floors: [{ outer, holes }],
// trapHoles: [{ c, r, ring }], pocket, outline } — all rings oriented so the
// region is on their left (outer CCW, holes CW in x/z).
export function roundedPlan(model) {
  if (model._roundPlan) return model._roundPlan;
  const { lab, spec } = model;
  const t = lab.wallT;
  const round = lab.corners !== 'sharp';
  const join = round ? C.JoinType.jtRound : C.JoinType.jtMiter;
  const openEnd = round ? C.EndType.etOpenRound : C.EndType.etOpenSquare;

  let merged;
  if (model.shape === 'mask') {
    // solid = the margin between the outline and the cell region + the walls
    const { open, squares } = maskCentrelines(model);
    const wallPaths = offset(open.map(toPath), t / 2, join, openEnd);
    const floorArea = treePaths(boolTree(C.ClipType.ctUnion, squares.map(toPath)));
    const margin = treePaths(boolTree(C.ClipType.ctDifference, [toPath(model.mask.outline)], floorArea));
    merged = union(wallPaths, margin);
  } else {
    const { open, rim } = model.shape === 'circle' ? circleCentrelines(model) : rectCentrelines(model);
    const wallPaths = open.length ? offset(open.map(toPath), t / 2, join, openEnd) : [];
    const rimPaths = offset([toPath(rim)], spec.rimT / 2, join, C.EndType.etClosedLine);
    merged = union(wallPaths, rimPaths);
  }
  let tree;
  if (round) {
    // closing: fillet every inside corner with radius f
    const f = Math.min(t * 0.6, spec.corridor * 0.2);
    tree = offsetTree(offset(merged, f, C.JoinType.jtRound, C.EndType.etClosedPolygon), -f);
  } else {
    // grow by a hair so solids that only touch at a corner point overlap
    // instead: a point contact would be a non-manifold edge once extruded
    const co = new C.ClipperOffset(4, 0.02 * SCALE);
    co.AddPaths(treePaths(boolTree(C.ClipType.ctUnion, merged)), C.JoinType.jtMiter, C.EndType.etClosedPolygon);
    tree = new C.PolyTree();
    co.Execute(tree, 0.05 * SCALE);
  }

  // walk the PolyTree: outer nodes are wall solids, hole nodes are floor areas
  const walls = [], floors = [];
  const orient = (ring, ccw) => (ringArea(ring) > 0 === ccw ? ring : ring.slice().reverse());
  // Each contour is read once and cached, so a floor's outline and the wall
  // hole it borders are the very same vertices. Near-duplicate vertices
  // (a few µm apart) are merged first: earcut turns them into stray slivers.
  const rings = new Map();
  const ringOfNode = (node) => {
    if (!rings.has(node)) rings.set(node, dropCollinear(fromPath(C.Clipper.CleanPolygon(node.Contour(), 0.01 * SCALE))));
    return rings.get(node);
  };
  const usable = (node) => ringOfNode(node).length >= 3;
  const visit = (node, depth) => {
    for (const child of node.Childs()) {
      if (!usable(child)) continue;
      const ring = ringOfNode(child);
      const kids = child.Childs().filter(usable).map(ringOfNode);
      if (!child.IsHole()) {
        walls.push({ outer: orient(ring, true), holes: kids.map((h) => orient(h, false)), depth });
      } else {
        floors.push({ outer: orient(ring, true), holes: kids.map((o) => orient(o, false)) });
      }
      visit(child, depth + 1);
    }
  };
  visit(tree, 0);

  const allRings = walls.flatMap((w) => [w.outer, ...w.holes]);
  const floorOf = (p) => floors.find((fl) => pointInRing(p, fl.outer) && !fl.holes.some((h) => pointInRing(p, h)));

  // circles kept ≥ 0.4 mm clear of every wall
  const fitCircle = (c, want, min) => {
    const fl = floorOf(c);
    if (!fl) return null;
    const r = Math.min(want, distToRings(c, allRings) - 0.4);
    if (r < min) return null;
    const ring = orient(circlePts(c, r), true);
    fl.holes.push(ring.slice().reverse()); // cut out of that floor's top face
    return { c, r, ring, floor: fl };
  };

  const marbleR = lab.marbleD / 2;
  const trapHoles = [];
  for (const cell of model.holes) {
    const h = fitCircle(model.cellCenter(cell), spec.corridor / 2 - 0.3, marbleR + 0.5);
    if (h) trapHoles.push(h);
  }
  const pocket = fitCircle(model.cellCenter(model.goal), spec.corridor / 2 - 0.8, 2);

  const outline = walls.find((w) => w.depth === 0)?.outer ?? [];
  model._roundPlan = { walls, floors, trapHoles, pocket, outline };
  return model._roundPlan;
}

// Split every triangle edge that has another vertex lying exactly on it, so
// neighbouring triangles (and the side walls) share whole edges.
export function splitAtVertices(tris, floatPts) {
  // exact integer (µm) arithmetic: a float test can disagree with itself
  // from the two sides of one edge
  const pts = floatPts.map(([x, z]) => [Math.round(x * SCALE), Math.round(z * SCALE)]);
  const out = [];
  const queue = tris.map((t) => t.slice());
  const onEdge = (a, b) => {
    const [ax, az] = pts[a], [bx, bz] = pts[b];
    const x0 = Math.min(ax, bx), x1 = Math.max(ax, bx), z0 = Math.min(az, bz), z1 = Math.max(az, bz);
    for (let m = 0; m < pts.length; m++) {
      const [mx, mz] = pts[m];
      if (mx < x0 || mx > x1 || mz < z0 || mz > z1) continue;
      if ((mx === ax && mz === az) || (mx === bx && mz === bz)) continue;
      if ((bx - ax) * (mz - az) - (bz - az) * (mx - ax) === 0) return m;
    }
    return -1;
  };
  let guard = tris.length * 50 + 1000;
  while (queue.length && guard-- > 0) {
    const [a, b, c] = queue.pop();
    // zero-area triangles carry no surface: drop them, the splits cover it
    if ((pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]) === 0) continue;
    let m;
    if ((m = onEdge(a, b)) >= 0) queue.push([a, m, c], [m, b, c]);
    else if ((m = onEdge(b, c)) >= 0) queue.push([a, b, m], [a, m, c]);
    else if ((m = onEdge(c, a)) >= 0) queue.push([a, b, m], [m, b, c]);
    else out.push([a, b, c]);
  }
  return out.concat(queue);
}

// ── 3D ──
export function buildRoundedMesh(model) {
  const { lab, spec } = model;
  const plan = roundedPlan(model);
  const hWall = lab.floorT + lab.wallH, hFloor = lab.floorT, hPocket = lab.floorT - spec.pocketD;

  const positions = [];
  const vmap = new Map();
  const vert = ([x, z], y) => {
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
  const emit = (a, b, c, want, floor) => {
    if (a === b || b === c || a === c) return;
    const ux = P(b, 0) - P(a, 0), uy = P(b, 1) - P(a, 1), uz = P(b, 2) - P(a, 2);
    const wx = P(c, 0) - P(a, 0), wy = P(c, 1) - P(a, 1), wz = P(c, 2) - P(a, 2);
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const out = floor ? floorIdx : bodyIdx;
    if (nx * want[0] + ny * want[1] + nz * want[2] < 0) out.push(a, c, b);
    else out.push(a, b, c);
  };

  // straight grid walls put vertices of one ring exactly on another ring's
  // line; the triangulator then leaves T-junctions that have to be split
  const splitOnEdges = lab.corners === 'sharp';
  const cap = (outer, holes, y, want, floor) => {
    const v2 = (r) => r.map(([x, z]) => new THREE.Vector2(x, z));
    let tris = THREE.ShapeUtils.triangulateShape(v2(outer), holes.map(v2));
    const pts = [outer, ...holes].flat();
    if (splitOnEdges) tris = splitAtVertices(tris, pts);
    // earcut's triangles all share one winding. Pick the flip from the
    // largest triangle, then apply it to every one: a near-zero sliver has
    // no trustworthy normal of its own and would otherwise come out flipped.
    const area2 = ([a, b, c]) =>
      (pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]);
    let ref = 0;
    for (const t of tris) if (Math.abs(area2(t)) > Math.abs(ref)) ref = area2(t);
    // plan (x, z) → world (x, y, z): +area in x/z means the normal points −y
    const flip = (ref > 0) === (want[1] > 0);
    const out = floor ? floorIdx : bodyIdx;
    for (const [a, b, c] of tris) {
      const ia = vert(pts[a], y), ib = vert(pts[b], y), ic = vert(pts[c], y);
      if (ia === ib || ib === ic || ia === ic) continue;
      if (flip) out.push(ia, ic, ib); else out.push(ia, ib, ic);
    }
  };

  // vertical band along a ring between y0 and y1; `side` = +1 faces the
  // right of each edge (outward for a left-hand region), −1 the left
  const band = (ring, y0, y1, side, floor) => {
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      const want = [side * (q[1] - p[1]), 0, -side * (q[0] - p[0])];
      const a = vert(p, y0), b = vert(q, y0), c = vert(q, y1), d = vert(p, y1);
      emit(a, b, c, want, floor);
      emit(a, c, d, want, floor);
    }
  };

  const up = [0, 1, 0], down = [0, -1, 0];
  const throughHoles = plan.trapHoles.map((h) => h.ring.slice().reverse());

  for (const w of plan.walls) {
    cap(w.outer, w.holes, hWall, up, false);
    // the board outline runs to the bed; every other wall edge sits on the floor
    band(w.outer, w.depth === 0 ? 0 : hFloor, hWall, 1, false);
    for (const h of w.holes) band(h, hFloor, hWall, 1, false);
    if (w.depth === 0) cap(w.outer, throughHoles, 0, down, false);
  }
  for (const fl of plan.floors) cap(fl.outer, fl.holes, hFloor, up, true);
  for (const h of plan.trapHoles) band(h.ring, 0, hFloor, -1, false);
  if (plan.pocket) {
    cap(plan.pocket.ring, [], hPocket, up, true);
    band(plan.pocket.ring, hPocket, hFloor, -1, true);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(bodyIdx.concat(floorIdx));
  geometry.addGroup(0, bodyIdx.length, 0);
  geometry.addGroup(bodyIdx.length, floorIdx.length, 1);
  geometry.computeVertexNormals();
  return geometry;
}

// ── 2D ──
export function drawRoundedPlan(ctx, model, colors) {
  const plan = roundedPlan(model);
  const path = (rings) => {
    ctx.beginPath();
    for (const r of rings) {
      r.forEach(([x, z], i) => (i ? ctx.lineTo(x, z) : ctx.moveTo(x, z)));
      ctx.closePath();
    }
  };
  ctx.fillStyle = colors.floor;
  path([plan.outline]);
  ctx.fill();
  if (plan.pocket) {
    ctx.fillStyle = colors.pocket;
    path([plan.pocket.ring]);
    ctx.fill();
  }
  ctx.fillStyle = colors.hole;
  for (const h of plan.trapHoles) {
    path([h.ring]);
    ctx.fill();
  }
  ctx.fillStyle = colors.wall;
  path(plan.walls.flatMap((w) => [w.outer, ...w.holes]));
  ctx.fill('evenodd');
}
