import * as THREE from 'three';
import ClipperLib from 'clipper-lib';
import { Font } from 'three/addons/loaders/FontLoader.js';
import { splitAtVertices, dropCollinear, pointInRing } from './labround.js';

// Text engraving (Pro): debosses a line of text into the UNDERSIDE of a
// finished board — the only face of a maze that isn't busy. The text is
// mirrored, so it reads correctly when the board is turned over.
//
// Works on any mesh whose underside is flat at y = 0: the bottom faces are
// lifted out, re-cut with the letters as holes, and each letter gets a
// shallow recess (roof + side walls) so the solid stays closed and manifold.

const C = ClipperLib;
const SCALE = 1000; // clipper works on integers: µm
export const ENGRAVE_MAX = 40;
const MARGIN = 2;   // mm kept clear of the board edge and of through-holes
const DEPTH = 0.6;  // mm — three 0.2 mm layers
// user-adjustable ranges (the sliders in the Appearance panel)
export const ENGRAVE_DEFAULTS = { size: 12, depth: 0.6, accent: true };
export const ENGRAVE_LIMITS = { size: [4, 40], depth: [0.2, 2] };
const clampTo = (v, [lo, hi], d) => (Number.isFinite(+v) ? Math.max(lo, Math.min(hi, +v)) : d);
export const normalizeEngrave = (o = {}) => ({
  size: clampTo(o.size, ENGRAVE_LIMITS.size, ENGRAVE_DEFAULTS.size),
  depth: clampTo(o.depth, ENGRAVE_LIMITS.depth, ENGRAVE_DEFAULTS.depth),
  accent: o.accent !== false,
});

const toPath = (pts) => pts.map(([x, z]) => ({ X: Math.round(x * SCALE), Y: Math.round(z * SCALE) }));
const fromPath = (path) => path.map((p) => [p.X / SCALE, p.Y / SCALE]);
const ringArea = (r) => {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const [x0, z0] = r[i], [x1, z1] = r[(i + 1) % r.length];
    a += x0 * z1 - x1 * z0;
  }
  return a / 2;
};
const ccw = (ring) => (ringArea(ring) > 0 ? ring : ring.slice().reverse());

// true when every edge of the input is shared by exactly two triangles by
// index (the labyrinth meshes are; the tile mesh welds by position only)
function isIndexedSolid(index) {
  const use = new Map();
  for (let i = 0; i < index.count; i += 3) {
    for (let e = 0; e < 3; e++) {
      const a = index.getX(i + e), b = index.getX(i + ((e + 1) % 3));
      const kk = a < b ? a * 4294967296 + b : b * 4294967296 + a;
      use.set(kk, (use.get(kk) ?? 0) + 1);
    }
  }
  for (const n of use.values()) if (n !== 2) return false;
  return true;
}

export const cleanEngraveText = (s) =>
  String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trimStart().slice(0, ENGRAVE_MAX);

// Returns { geometry, note } — geometry is a NEW BufferGeometry when the text
// was cut, or the input untouched (with a note saying why) when it could not.
// opts: minSolid — thinnest solid above the underside (mm); size — letter
// height in mm; depth — how far the text is cut in; accent — paint the cut
// in the second colour (true) or leave it the base colour (false).
export function engraveBase(geometry, rawText, fontData, opts = {}) {
  const { minSolid = Infinity } = opts;
  const want = normalizeEngrave(opts);
  const text = cleanEngraveText(rawText).trim();
  if (!text) return { geometry, note: '' };
  // always leave 0.6 mm of floor above the letters
  const depth = +Math.min(want.depth, minSolid - 0.6).toFixed(2);
  if (!(depth >= 0.2)) return { geometry, note: 'engraving skipped — the base is too thin' };

  const pos = geometry.attributes.position;
  const index = geometry.index;
  if (!index) return { geometry, note: 'engraving skipped' };

  // ── 1. the flat underside: triangles with all three corners at y = 0 ──
  const key2 = (v) => `${Math.round(pos.getX(v) * 1e4)},${Math.round(pos.getZ(v) * 1e4)}`;
  const node = new Map();   // plan position → node id
  const nodeXZ = [];        // node id → [x, z]
  const nodeOf = (v) => {
    const k = key2(v);
    let n = node.get(k);
    if (n === undefined) { n = nodeXZ.length; node.set(k, n); nodeXZ.push([pos.getX(v), pos.getZ(v)]); }
    return n;
  };
  const bottom = []; // { tri: index offset, n: [a, b, c] }
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    if (Math.abs(pos.getY(a)) > 1e-5 || Math.abs(pos.getY(b)) > 1e-5 || Math.abs(pos.getY(c)) > 1e-5) continue;
    bottom.push({ tri: i, n: [nodeOf(a), nodeOf(b), nodeOf(c)] });
  }
  if (!bottom.length) return { geometry, note: 'engraving skipped' };

  // handles and other add-ons have undersides of their own: keep only the
  // biggest connected patch (the board)
  const parent = bottom.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const edgeOwner = new Map();
  const ekey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  bottom.forEach(({ n }, t) => {
    for (let k = 0; k < 3; k++) {
      const e = ekey(n[k], n[(k + 1) % 3]);
      if (edgeOwner.has(e)) parent[find(t)] = find(edgeOwner.get(e));
      else edgeOwner.set(e, t);
    }
  });
  const areaOf = new Map();
  bottom.forEach(({ n }, t) => {
    const [a, b, c] = n.map((i) => nodeXZ[i]);
    const ar = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    areaOf.set(find(t), (areaOf.get(find(t)) ?? 0) + ar);
  });
  let main = -1, mainArea = 0;
  for (const [root, ar] of areaOf) if (ar > mainArea) { mainArea = ar; main = root; }
  const patch = bottom.filter((_, t) => find(t) === main);

  // ── 2. its boundary loops ──
  const count = new Map();
  for (const { n } of patch) {
    for (let k = 0; k < 3; k++) {
      const e = ekey(n[k], n[(k + 1) % 3]);
      count.set(e, (count.get(e) ?? 0) + 1);
    }
  }
  const next = new Map();
  for (const { n } of patch) {
    for (let k = 0; k < 3; k++) {
      const a = n[k], b = n[(k + 1) % 3];
      if (count.get(ekey(a, b)) !== 1) continue;
      if (next.has(a)) return { geometry, note: 'engraving skipped' }; // pinched outline
      next.set(a, b);
    }
  }
  const loops = [];
  const seen = new Set();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let v = start;
    while (v !== undefined && !seen.has(v)) { seen.add(v); loop.push(nodeXZ[v]); v = next.get(v); }
    if (v !== start || loop.length < 3) return { geometry, note: 'engraving skipped' };
    loops.push(loop);
  }

  // outer rings and the holes directly inside them
  const depthOf = loops.map((l, i) => loops.reduce((d, o, j) => d + (i !== j && pointInRing(l[0], o) ? 1 : 0), 0));
  const regions = [];
  loops.forEach((l, i) => { if (depthOf[i] % 2 === 0) regions.push({ outer: l, holes: [], d: depthOf[i] }); });
  loops.forEach((l, i) => {
    if (depthOf[i] % 2 === 0) return;
    const host = regions.find((r) => r.d === depthOf[i] - 1 && pointInRing(l[0], r.outer));
    if (host) host.holes.push(l);
  });
  regions.sort((a, b) => Math.abs(ringArea(b.outer)) - Math.abs(ringArea(a.outer)));
  const board = regions[0];

  // ── 3. the letters, fitted to the board and mirrored ──
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of board.outer) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  const shapes = new Font(fontData).generateShapes(text, 10);
  const glyphRings = [];
  for (const s of shapes) {
    const { shape, holes } = s.extractPoints(6);
    for (const r of [shape, ...holes]) if (r.length >= 3) glyphRings.push(r.map((p) => [p.x, p.y]));
  }
  if (!glyphRings.length) return { geometry, note: 'engraving skipped — no printable characters' };
  let tx0 = Infinity, tx1 = -Infinity, ty0 = Infinity, ty1 = -Infinity;
  for (const r of glyphRings) {
    for (const [x, y] of r) {
      tx0 = Math.min(tx0, x); tx1 = Math.max(tx1, x);
      ty0 = Math.min(ty0, y); ty1 = Math.max(ty1, y);
    }
  }
  const tw = tx1 - tx0 || 1, th = ty1 - ty0 || 1;
  // asked-for letter height, shrunk if the line would not fit on the board
  const k = Math.min(want.size / th, ((x1 - x0) * 0.9) / tw, ((z1 - z0) * 0.6) / th);
  if (k * th < 2.5) return { geometry, note: 'engraving skipped — the text is too long for this board' };
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const tcx = (tx0 + tx1) / 2, tcy = (ty0 + ty1) / 2;
  // seen from below, the board's x runs right-to-left and −z is still "up"
  const place = ([x, y]) => [cx - (x - tcx) * k, cz - (y - tcy) * k];

  const bool = (type, subj, clip, fill) => {
    const c = new C.Clipper();
    c.AddPaths(subj, C.PolyType.ptSubject, true);
    if (clip) c.AddPaths(clip, C.PolyType.ptClip, true);
    const tree = new C.PolyTree();
    c.Execute(type, tree, fill, C.PolyFillType.pftNonZero);
    return tree;
  };
  const co = new C.ClipperOffset(2, 0.02 * SCALE);
  co.AddPaths([board.outer, ...board.holes].map((r) => toPath(r)), C.JoinType.jtRound, C.EndType.etClosedPolygon);
  const safe = new C.Paths();
  co.Execute(safe, -MARGIN * SCALE);
  if (!safe.length) return { geometry, note: 'engraving skipped' };
  const cut = bool(C.ClipType.ctIntersection, glyphRings.map((r) => toPath(r.map(place))), safe, C.PolyFillType.pftEvenOdd);
  // grow by a hair: strokes that only touch at a point would otherwise
  // leave a non-manifold edge
  const grow = new C.ClipperOffset(2, 0.02 * SCALE);
  grow.AddPaths(C.Clipper.PolyTreeToPaths(cut), C.JoinType.jtRound, C.EndType.etClosedPolygon);
  const tree = new C.PolyTree();
  grow.Execute(tree, 0.04 * SCALE);

  // ── 4. rebuild ──
  const positions = Array.from(pos.array);
  const vmap = new Map();
  for (let v = 0; v < pos.count; v++) {
    const kk = `${Math.round(pos.getX(v) * 1e4)},${Math.round(pos.getY(v) * 1e4)},${Math.round(pos.getZ(v) * 1e4)}`;
    if (!vmap.has(kk)) vmap.set(kk, v);
  }
  const vert = ([x, z], y) => {
    const kk = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let i = vmap.get(kk);
    if (i === undefined) { i = positions.length / 3; positions.push(x, y, z); vmap.set(kk, i); }
    return i;
  };
  const body = [], inlay = [];
  // flat face looking down (−y): in plan, +area ⇒ normal −y
  const cap = (outer, holes, y, out) => {
    const v2 = (r) => r.map(([x, z]) => new THREE.Vector2(x, z));
    const pts = [outer, ...holes].flat();
    const tris = splitAtVertices(THREE.ShapeUtils.triangulateShape(v2(outer), holes.map(v2)), pts);
    for (const [a, b, c] of tris) {
      const ar = (pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]);
      const ia = vert(pts[a], y), ib = vert(pts[b], y), ic = vert(pts[c], y);
      if (ia === ib || ib === ic || ia === ic) continue;
      if (ar > 0) out.push(ia, ib, ic); else out.push(ia, ic, ib);
    }
  };
  // side wall of a recess along a CCW ring; side −1 faces the ring's inside
  const band = (ring, side, out) => {
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      const wx = side * (q[1] - p[1]), wz = -side * (q[0] - p[0]);
      const a = vert(p, 0), b = vert(q, 0), c = vert(q, depth), d = vert(p, depth);
      for (const [i0, i1, i2] of [[a, b, c], [a, c, d]]) {
        if (i0 === i1 || i1 === i2 || i0 === i2) continue;
        const ux = positions[i1 * 3] - positions[i0 * 3], uy = positions[i1 * 3 + 1] - positions[i0 * 3 + 1], uz = positions[i1 * 3 + 2] - positions[i0 * 3 + 2];
        const vx = positions[i2 * 3] - positions[i0 * 3], vy = positions[i2 * 3 + 1] - positions[i0 * 3 + 1], vz = positions[i2 * 3 + 2] - positions[i0 * 3 + 2];
        const nx = uy * vz - uz * vy, nz = ux * vy - uy * vx;
        if (nx * wx + nz * wz < 0) out.push(i0, i2, i1); else out.push(i0, i1, i2);
      }
    }
  };

  const rings = new Map();
  const ringOf = (n) => {
    if (!rings.has(n)) rings.set(n, ccw(dropCollinear(fromPath(C.Clipper.CleanPolygon(n.Contour(), 0.01 * SCALE)))));
    return rings.get(n);
  };
  const ok = (n) => ringOf(n).length >= 3 && Math.abs(ringArea(ringOf(n))) > 0.02;
  const letters = []; // rings cut out of the board's underside
  const walk = (n) => {
    for (const child of n.Childs()) {
      if (!ok(child)) continue;
      const ring = ringOf(child);
      const kids = child.Childs().filter(ok);
      const kidRings = kids.map((c) => ringOf(c).slice().reverse());
      if (!child.IsHole()) {
        letters.push(ring);
        cap(ring, kidRings, depth, want.accent ? inlay : body);   // recess roof
        band(ring, -1, body);
      } else {
        cap(ring, kidRings, 0, body);        // island inside a letter (the middle of an "O")
        band(ring, 1, body);
      }
      walk(child);
    }
  };
  // only top-level letters are holes in the board face; islands are handled in walk()
  const top = [];
  for (const child of tree.Childs()) if (ok(child)) top.push(ringOf(child).slice().reverse());
  walk(tree);
  if (!letters.length) return { geometry, note: 'engraving skipped — no room for the text on this base' };
  cap(board.outer, [...board.holes, ...top], 0, body);

  // original triangles, minus the board's old underside
  const dropped = new Set(patch.map((p) => p.tri));
  const g1 = geometry.groups[1];
  const inGroove = (i) => g1 && i >= g1.start && i < g1.start + g1.count;
  const bodyIdx = [], grooveIdx = [];
  for (let i = 0; i < index.count; i += 3) {
    if (dropped.has(i)) continue;
    (inGroove(i) ? grooveIdx : bodyIdx).push(index.getX(i), index.getX(i + 1), index.getX(i + 2));
  }
  const outBody = bodyIdx.concat(body), outGroove = grooveIdx.concat(inlay);
  // never hand back a broken solid: if the cut left an open or doubled edge
  // (a glyph the font draws badly), keep the plain base instead
  const all = outBody.concat(outGroove);
  const edgeUse = new Map();
  for (let i = 0; i < all.length; i += 3) {
    for (let e = 0; e < 3; e++) {
      const a = all[i + e], b = all[i + ((e + 1) % 3)];
      const kk = a < b ? a * 4294967296 + b : b * 4294967296 + a;
      edgeUse.set(kk, (edgeUse.get(kk) ?? 0) + 1);
    }
  }
  if (isIndexedSolid(index)) {
    for (const n of edgeUse.values()) {
      if (n !== 2) return { geometry, note: 'engraving skipped — that text can’t be cut cleanly, try other characters' };
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setIndex(outBody.concat(outGroove));
  out.addGroup(0, outBody.length, 0);
  out.addGroup(outBody.length, outGroove.length, 1);
  out.computeVertexNormals();
  const shrunk = k * th < want.size - 0.05 ? ' (shrunk to fit)' : '';
  const capped = depth < want.depth - 0.001 ? ` (base allows ${depth} mm)` : '';
  return {
    geometry: out,
    note: `“${text}” engraved underneath · letters ${+(k * th).toFixed(1)} mm${shrunk} · ${depth} mm deep${capped}`,
  };
}
