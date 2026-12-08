import * as THREE from 'three';
import ClipperLib from 'clipper-lib';
import { Font } from 'three/addons/loaders/FontLoader.js';
import { splitAtVertices, dropCollinear, pointInRing } from './labround.js';

// Text engraving (Pro): debosses a line of text into a flat outer face of a
// finished board — one of its four sides, or the underside as a fallback.
//
// The cutter (engraveFlat) works on a face lying flat at y = 0 looking down:
// the face's triangles are lifted out, re-cut with the letters as holes, and
// each letter gets a shallow recess (roof + side walls) so the solid stays
// closed and manifold. Seen from outside, the text reads the right way round.

const C = ClipperLib;
const SCALE = 1000; // clipper works on integers: µm
export const ENGRAVE_MAX = 40;
const MARGIN = 2;   // mm kept clear of the board edge and of through-holes
const DEPTH = 0.6;  // mm — three 0.2 mm layers
// user-adjustable ranges (the sliders in the Appearance panel)
export const ENGRAVE_DEFAULTS = { size: 8, depth: 0.6, accent: true, side: 'front', pos: { x: 0, y: 0 } };
export const ENGRAVE_SIDES = ['front', 'right', 'back', 'left', 'bottom'];
export const ENGRAVE_LIMITS = { size: [3, 20], depth: [0.2, 2] };
const clampTo = (v, [lo, hi], d) => (Number.isFinite(+v) ? Math.max(lo, Math.min(hi, +v)) : d);
export const normalizeEngrave = (o = {}) => ({
  size: clampTo(o.size, ENGRAVE_LIMITS.size, ENGRAVE_DEFAULTS.size),
  depth: clampTo(o.depth, ENGRAVE_LIMITS.depth, ENGRAVE_DEFAULTS.depth),
  accent: o.accent !== false,
  side: ENGRAVE_SIDES.includes(o.side) ? o.side : ENGRAVE_DEFAULTS.side,
  // where the text sits on its face, as the reader sees it: −1…1 of the free
  // room, x to the right, y downwards; 0,0 is the centre
  pos: { x: clampTo(o.pos?.x, [-1, 1], 0), y: clampTo(o.pos?.y, [-1, 1], 0) },
});
// the face the last engraveBase call cut into, for the placement pad
let lastLayout = null;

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
//
// engraveBase() cuts the text into one of the board's flat SIDE faces. It
// turns the mesh so that side lies where the underside normally is, runs the
// same flat cutter, and turns the result back. A board with no flat face on
// that side (a circle, the point of a star) gets the text underneath instead.
const OUT = { front: [0, 0, 1], back: [0, 0, -1], right: [1, 0, 0], left: [-1, 0, 0] };

function turned(geometry, n, back) {
  // x′ = e·v, y′ = d − n·v, z′ = −y   (e = n × up), so the face's outward
  // normal points down, world "up" is the top of the text
  const e = [-n[2], 0, n[0]];
  const src = geometry.attributes.position;
  const out = new Float32Array(src.count * 3);
  let d = back?.d;
  if (d === undefined) {
    d = -Infinity;
    for (let i = 0; i < src.count; i++) d = Math.max(d, n[0] * src.getX(i) + n[2] * src.getZ(i));
  }
  for (let i = 0; i < src.count; i++) {
    const x = src.getX(i), y = src.getY(i), z = src.getZ(i);
    if (!back) {
      out[i * 3] = e[0] * x + e[2] * z;
      // offset outlines wobble by up to the arc tolerance (20 µm): pull the face truly flat
      const h = d - (n[0] * x + n[2] * z);
      out[i * 3 + 1] = h < 0.03 ? 0 : h;
      out[i * 3 + 2] = -y;
    } else {
      // inverse: v = e·x′ + n·(d − y′) + up·(−z′)
      out[i * 3] = e[0] * x + n[0] * (d - y);
      out[i * 3 + 1] = -z;
      out[i * 3 + 2] = e[2] * x + n[2] * (d - y);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  g.setIndex(Array.from(geometry.index.array));
  for (const grp of geometry.groups) g.addGroup(grp.start, grp.count, grp.materialIndex);
  return { geometry: g, d };
}

// opts: side — 'front' | 'right' | 'back' | 'left'; sideSolid — solid depth
// behind a side face (mm); minSolid — thinnest floor above the underside;
// size / depth / accent as in engraveFlat.
export function engraveBase(geometry, rawText, fontData, opts = {}) {
  if (!cleanEngraveText(rawText).trim() || !geometry.index) return { geometry, note: '' };
  const side = ENGRAVE_SIDES.includes(opts.side) ? opts.side : ENGRAVE_DEFAULTS.side;
  lastLayout = null;
  const done = (r) => ({ ...r, layout: lastLayout });
  if (side === 'bottom') return done(engraveFlat(geometry, rawText, fontData, { ...opts, where: 'underneath' }));
  // 1. wrapped round the outer wall — works on any outline, curved ones too
  const frame = opts.frame ?? engraveFrame(geometry);
  let r = frame ? engraveWall(geometry, frame, rawText, fontData, { ...opts, side }) : { geometry, note: '' };
  if (r.geometry !== geometry) return done(r);
  // 2. a wall the wrap can't read (add-ons on it): the flat-face cutter
  const n = OUT[side];
  const t = turned(geometry, n);
  const fl = engraveFlat(t.geometry, rawText, fontData, { ...opts, minSolid: opts.sideSolid ?? 4, where: `on the ${side} side`, face: true });
  if (fl.geometry !== t.geometry) {
    const back = turned(fl.geometry, n, { d: t.d }).geometry;
    back.computeVertexNormals();
    return done({ geometry: back, note: fl.note });
  }
  // 3. underneath
  const under = engraveFlat(geometry, rawText, fontData, { ...opts, where: 'underneath' });
  return done(under.geometry !== geometry
    ? { geometry: under.geometry, note: `no room on the ${side} side — ${under.note}` }
    : { geometry, note: r.note || fl.note || under.note });
}

const ekey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

// patch: [{ tri, n: [a, b, c] }] over 2D nodes nodeXY → the biggest region
// of the patch as { outer, holes } rings, or { note } when it has no clean outline
function boardOf(patch, nodeXY) {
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
      if (next.has(a)) return { note: 'engraving skipped (pinch)' }; // pinched outline
      next.set(a, b);
    }
  }
  const loops = [];
  const seen = new Set();
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop = [];
    let v = start;
    while (v !== undefined && !seen.has(v)) { seen.add(v); loop.push(nodeXY[v]); v = next.get(v); }
    if (v !== start || loop.length < 3) return { note: 'engraving skipped (loop)' };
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
  return regions[0] ? { board: regions[0] } : { note: 'engraving skipped (no face)' };
}

// the flat underside of a mesh: its triangles (patch) and outline (board)
function flatFace(geometry) {
  const pos = geometry.attributes.position;
  const index = geometry.index;
  if (!index) return { note: 'engraving skipped' };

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
  if (!bottom.length) return { note: 'engraving skipped (no face)' };

  // handles and other add-ons have undersides of their own: keep only the
  // biggest connected patch (the board)
  const parent = bottom.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const edgeOwner = new Map();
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
  const b = boardOf(patch, nodeXZ);
  return b.board ? { patch, board: b.board } : b;
}

// the original triangles minus the lifted-out patch, plus the new faces
// (body → group 0, inlay → group 1). null when the result is not a closed solid.
function assemble(geometry, positions, patch, body, inlay) {
  const index = geometry.index;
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
      if (n !== 2) return null;
    }
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setIndex(outBody.concat(outGroove));
  out.addGroup(0, outBody.length, 0);
  out.addGroup(outBody.length, outGroove.length, 1);
  out.computeVertexNormals();
  return out;
}

function engraveFlat(geometry, rawText, fontData, opts = {}) {
  const { minSolid = Infinity, where = 'underneath', face = false } = opts;
  const want = normalizeEngrave(opts);
  const text = cleanEngraveText(rawText).trim();
  if (!text) return { geometry, note: '' };
  // always leave 0.6 mm of floor above the letters
  const depth = +Math.min(want.depth, minSolid - 0.6).toFixed(2);
  if (!(depth >= 0.2)) return { geometry, note: 'engraving skipped — the base is too thin' };

  const pos = geometry.attributes.position;
  const index = geometry.index;
  const f = flatFace(geometry);
  if (!f.board) return { geometry, note: f.note };
  const { patch, board } = f;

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
  // a side face is a low strip: use all of it but the safety margin
  const roomW = face ? x1 - x0 - 2 * MARGIN - 1 : (x1 - x0) * 0.9;
  const roomH = face ? z1 - z0 - 2 * MARGIN - 0.6 : (z1 - z0) * 0.6;
  if (!(roomW > 0 && roomH > 0)) return { geometry, note: 'engraving skipped — no room for the text' };
  const k = Math.min(want.size / th, roomW / tw, roomH / th);
  if (k * th < 2.5) return { geometry, note: 'engraving skipped — the text is too long for this board' };
  // the user's placement: slide the line inside the room that is left over
  // pos is a fraction of the face's half-extent; keep the line on the face
  const slackX = Math.max(0, (x1 - x0 - 2 * MARGIN - k * tw) / 2);
  const slackZ = Math.max(0, (z1 - z0 - 2 * MARGIN - k * th) / 2);
  const cx = (x0 + x1) / 2 - clampTo(want.pos.x * (x1 - x0) / 2, [-slackX, slackX], 0);
  const cz = (z0 + z1) / 2 + clampTo(want.pos.y * (z1 - z0) / 2, [-slackZ, slackZ], 0);
  const tcx = (tx0 + tx1) / 2, tcy = (ty0 + ty1) / 2;
  lastLayout = { kind: face ? 'face' : 'bottom', w: k * tw, h: k * th, text };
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
  if (!safe.length) return { geometry, note: 'engraving skipped (no room)' };
  const glyphPaths = glyphRings.map((r) => toPath(r.map(place)));
  const cut = bool(C.ClipType.ctIntersection, glyphPaths, safe, C.PolyFillType.pftEvenOdd);
  const areaSum = (paths) => Math.abs(paths.reduce((a, p) => a + C.Clipper.Area(p), 0));
  const kept = areaSum(C.Clipper.PolyTreeToPaths(cut));
  const whole = areaSum(C.Clipper.PolyTreeToPaths(bool(C.ClipType.ctUnion, glyphPaths, null, C.PolyFillType.pftEvenOdd)));
  if (!(kept > 0)) return { geometry, note: 'engraving skipped — the name is off the board there, drag it back in' };
  const clipped = kept < whole * 0.985 ? ' · part of the name is cut off by an edge or a hole — drag it clear' : '';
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

  const out = assemble(geometry, positions, patch, body, inlay);
  if (!out) return { geometry, note: 'engraving skipped — that text can’t be cut cleanly, try other characters' };
  const shrunk = k * th < want.size - 0.05 ? ' (shrunk to fit)' : '';
  const capped = depth < want.depth - 0.001 ? ` (base allows ${depth} mm)` : '';
  return {
    geometry: out,
    note: `“${text}” engraved ${where} · letters ${+(k * th).toFixed(1)} mm${shrunk} · ${depth} mm deep${capped}${clipped}`,
  };
}
// ── the outer wall, unrolled ──
// A board is its outline pushed straight up, so the outer wall unrolls into a
// flat strip: u = distance along the outline (reading left to right from
// outside), v = height. The wall cutter works in that strip and folds the
// result back round the outline, one flat facet per outline edge.

// Text-independent description of a board's engravable faces. null when the
// mesh has no readable underside outline.
export function engraveFrame(geometry) {
  if (!geometry?.index) return null;
  const f = flatFace(geometry);
  if (!f.board) return null;
  let ring = f.board.outer.map(([x, z]) => [x, z]);
  // walk the outline so that, seen from outside, we move to the reader's right
  if (ringArea(ring) > 0) ring.reverse();
  const n = ring.length;
  if (n < 3) return null;
  const u = [0];
  for (let i = 0; i < n; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % n];
    const next = Math.round((u[i] + Math.hypot(bx - ax, bz - az)) * SCALE) / SCALE;
    u.push(Math.max(next, u[i] + 1 / SCALE));
  }
  const L = u[n];
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of ring) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
  // wall triangles: upright, every corner over an outline vertex, spanning one edge
  const pos = geometry.attributes.position, index = geometry.index;
  const key = (x, z) => `${Math.round(x * 1e4)},${Math.round(z * 1e4)}`;
  const at = new Map(ring.map(([x, z], i) => [key(x, z), i]));
  const wall = [];
  let y0, y1;
  const bot = new Array(n).fill(Infinity), top = new Array(n).fill(-Infinity);
  for (let i = 0; i < index.count; i += 3) {
    const v = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
    const r = v.map((q) => at.get(key(pos.getX(q), pos.getZ(q))));
    if (r.some((q) => q === undefined)) continue;
    const lo = Math.min(...r), hi = Math.max(...r);
    if (lo === hi) continue;
    let strip;
    if (r.every((q) => q === lo || q === hi) && hi - lo === 1) strip = lo;
    else if (r.every((q) => q === 0 || q === n - 1)) strip = n - 1;
    else continue;
    wall.push({ tri: i, strip, v, r });
    for (const q of v) { bot[strip] = Math.min(bot[strip], pos.getY(q)); top[strip] = Math.max(top[strip], pos.getY(q)); }
  }
  // the wall's usual height (a tile board's rim can step up and down)
  const mid = (a) => { const f2 = a.filter(Number.isFinite).sort((p, q) => p - q); return f2.length ? f2[f2.length >> 1] : 0; };
  y0 = mid(bot); y1 = mid(top);
  // where each named side sits on the outline: straight out from the middle
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const anchors = {};
  for (const [name, [dx, , dz]] of Object.entries(OUT)) {
    let best = -Infinity, s = 0;
    for (let i = 0; i < n; i++) {
      const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % n];
      const ex = bx - ax, ez = bz - az;
      const den = dx * ez - dz * ex;
      if (Math.abs(den) < 1e-12) continue;
      const t = ((ax - cx) * ez - (az - cz) * ex) / den;      // along the ray
      const w = ((ax - cx) * dz - (az - cz) * dx) / den;      // along the edge
      if (w < 0 || w > 1 || t <= best) continue;
      best = t; s = u[i] + w * (u[i + 1] - u[i]);
    }
    anchors[name] = s;
  }
  return { ring, u, L, n, wall: wall.length && y1 - y0 > 1 ? wall : [], y0, y1, bot, top, x0, x1, z0, z1, anchors };
}

const wrap = (s, L) => ((s % L) + L) % L;
// outline point and outward normal at distance s along it
function ringAt(frame, s) {
  const { ring, u, n, L } = frame;
  s = wrap(s, L);
  let lo = 0, hi = n - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (u[m] <= s) lo = m; else hi = m - 1; }
  const [ax, az] = ring[lo], [bx, bz] = ring[(lo + 1) % n];
  const t = (s - u[lo]) / (u[lo + 1] - u[lo]);
  const len = Math.hypot(bx - ax, bz - az) || 1;
  const tx = (bx - ax) / len, tz = (bz - az) / len;
  return { p: [ax + (bx - ax) * t, az + (bz - az) * t], t: [tx, tz], n: [-tz, tx] };
}

// Where the name sits for these options, in 3D: centre p, outward normal n,
// and the text's own right / up directions. For the ghost and hit-testing.
export function engraveSpot(frame, opts) {
  const o = normalizeEngrave(opts);
  if (o.side === 'bottom' || !frame.wall.length) {
    const x = (frame.x0 + frame.x1) / 2 - o.pos.x * (frame.x1 - frame.x0) / 2;
    const z = (frame.z0 + frame.z1) / 2 + o.pos.y * (frame.z1 - frame.z0) / 2;
    return { side: 'bottom', p: [x, 0, z], n: [0, -1, 0], right: [-1, 0, 0], up: [0, 0, -1] };
  }
  const s = wrap(frame.anchors[o.side] + o.pos.x * frame.L / 2, frame.L);
  const a = ringAt(frame, s);
  const y = (frame.y0 + frame.y1) / 2 - o.pos.y * (frame.y1 - frame.y0) / 2;
  return { side: o.side, s, p: [a.p[0], y, a.p[1]], n: [a.n[0], 0, a.n[1]], right: [a.t[0], 0, a.t[1]], up: [0, 1, 0] };
}

// A point on the model (and the face normal there) → the side / pos that puts
// the name on it. null when the point is not on the underside or outer wall.
export function engravePick(frame, point, normal) {
  const [x, y, z] = point;
  const cl = (v) => Math.max(-1, Math.min(1, v));
  if (normal[1] < -0.7 && y < 2.2) {
    return {
      side: 'bottom',
      pos: { x: cl(-(x - (frame.x0 + frame.x1) / 2) / ((frame.x1 - frame.x0) / 2)), y: cl((z - (frame.z0 + frame.z1) / 2) / ((frame.z1 - frame.z0) / 2)) },
    };
  }
  if (!frame.wall.length || Math.abs(normal[1]) > 0.5) return null;
  // nearest outline point
  const { ring, u, n, L } = frame;
  let best = Infinity, s = 0, out = false;
  for (let i = 0; i < n; i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[(i + 1) % n];
    const ex = bx - ax, ez = bz - az;
    const w = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez || 1)));
    const d = Math.hypot(x - ax - ex * w, z - az - ez * w);
    if (d < best) { best = d; s = u[i] + w * (u[i + 1] - u[i]); out = -ez * normal[0] + ex * normal[2] > 0; }
  }
  if (best > 2.6 || !out) return null; // inside walls, holes, the far side of the rim
  let side = 'front', off = Infinity;
  for (const name of Object.keys(OUT)) {
    const d = wrap(s - frame.anchors[name] + L / 2, L) - L / 2;
    if (Math.abs(d) < Math.abs(off)) { off = d; side = name; }
  }
  return { side, pos: { x: cl(off / (L / 2)), y: cl(((frame.y0 + frame.y1) / 2 - y) / ((frame.y1 - frame.y0) / 2)) } };
}

function engraveWall(geometry, frame, rawText, fontData, opts = {}) {
  const want = normalizeEngrave(opts);
  const text = cleanEngraveText(rawText).trim();
  const sideSolid = opts.sideSolid ?? 4;
  const depth = +Math.min(want.depth, sideSolid - 0.6).toFixed(2);
  if (!(depth >= 0.2)) return { geometry, note: 'engraving skipped — the rim is too thin' };
  if (!frame.wall.length) return { geometry, note: 'engraving skipped (no wall)' };
  const { ring, u, L, n } = frame;
  const H = frame.y1 - frame.y0;

  // ── the letters ──
  const shapes = new Font(fontData).generateShapes(text, 10);
  const glyphRings = [];
  for (const s of shapes) {
    const { shape, holes } = s.extractPoints(6);
    for (const r of [shape, ...holes]) if (r.length >= 3) glyphRings.push(r.map((p) => [p.x, p.y]));
  }
  if (!glyphRings.length) return { geometry, note: 'engraving skipped — no printable characters' };
  let tx0 = Infinity, tx1 = -Infinity, ty0 = Infinity, ty1 = -Infinity;
  for (const r of glyphRings) for (const [x, y] of r) {
    tx0 = Math.min(tx0, x); tx1 = Math.max(tx1, x); ty0 = Math.min(ty0, y); ty1 = Math.max(ty1, y);
  }
  const tw = tx1 - tx0 || 1, th = ty1 - ty0 || 1;
  const roomH = H - 2 * MARGIN - 0.6;
  if (!(roomH > 0)) return { geometry, note: 'engraving skipped — the side is too low for text' };
  let k = Math.min(want.size / th, (L * 0.5) / tw, roomH / th);
  if (k * th < 2.5) return { geometry, note: 'engraving skipped — the text is too long for this board' };
  let w = k * tw, h = k * th;

  // ── unroll, with the seam on the far side of the board from the text ──
  const sc = wrap(frame.anchors[want.side] + want.pos.x * L / 2, L);
  let r0 = 0, far = Infinity;
  for (let i = 0; i < n; i++) {
    const d = Math.abs(wrap(u[i] - sc, L) - L / 2);
    if (d < far) { far = d; r0 = i; }
  }
  const R = [], U = [];
  for (let j = 0; j <= n; j++) {
    const i = (r0 + j) % n;
    R.push(ring[i]);
    U.push(j === n ? L : wrap(u[i] - u[r0], L));
  }
  for (let j = 0; j <= n; j++) U[j] = Math.round(U[j] * SCALE) / SCALE;
  const S = wrap(sc - u[r0], L);
  let jA = 0, jB = n - 1;
  while (jA < n - 1 && U[jA + 1] <= S - w / 2 - MARGIN - 1) jA++;
  while (jB > 0 && U[jB] >= S + w / 2 + MARGIN + 1) jB--;
  if (jA > jB) return { geometry, note: 'engraving skipped (no wall)' };

  // ── the patch of wall under the text, as a 2D region ──
  const pos = geometry.attributes.position;
  const key2 = (x, z) => `${Math.round(x * 1e4)},${Math.round(z * 1e4)}`;
  const node = new Map(), nodeUV = [];
  const patch = [];
  for (const wt of frame.wall) {
    const j = wrap(wt.strip - r0, n);
    if (j < jA || j > jB) continue;
    const kA = key2(R[j][0], R[j][1]);
    const ids = wt.v.map((q) => {
      const col = key2(pos.getX(q), pos.getZ(q)) === kA ? j : j + 1;
      const kk = `${col},${Math.round(pos.getY(q) * 1e4)}`;
      let id = node.get(kk);
      if (id === undefined) { id = nodeUV.length; node.set(kk, id); nodeUV.push([U[col], pos.getY(q)]); }
      return id;
    });
    patch.push({ tri: wt.tri, n: ids });
  }
  if (!patch.length) return { geometry, note: 'engraving skipped (no wall)' };
  const b = boardOf(patch, nodeUV);
  if (!b.board) return { geometry, note: b.note };
  const board = b.board;
  // the flat wall here may be lower than the board (rounded or stepped
  // tops): fit the line to the stretch that is really there
  let v0 = -Infinity, v1 = Infinity;
  for (let j = jA; j <= jB; j++) {
    if (U[j + 1] < S - w / 2 || U[j] > S + w / 2) continue;
    const i = (r0 + j) % n;
    v0 = Math.max(v0, frame.bot[i]); v1 = Math.min(v1, frame.top[i]);
  }
  const fit = (v1 - v0 - 2 * MARGIN - 0.6) / th;
  if (fit < k) { k = fit; w = k * tw; h = k * th; }
  if (!(k * th >= 2.5)) return { geometry, note: 'engraving skipped — the side is too low for text there' };
  const slackY = Math.max(0, (v1 - v0 - 2 * MARGIN - h) / 2 - 0.3);
  const vc = (v0 + v1) / 2 - clampTo(want.pos.y * H / 2, [-slackY, slackY], 0);

  // ── the facets: strip j is the flat face over outline edge R[j] → R[j+1] ──
  const norm = [], tang = [];
  for (let j = 0; j < n; j++) {
    const ex = R[j + 1][0] - R[j][0], ez = R[j + 1][1] - R[j][1], len = Math.hypot(ex, ez) || 1;
    tang.push([ex / len, ez / len]);
    norm.push([-ez / len, ex / len]);
  }
  // wall normal at vertex j, averaged over a stretch W either side — NOT
  // re-normalised: the plain average can't change faster than 1/W, which
  // keeps neighbouring recess-floor points in order round a corner (and the
  // cut is never deeper than `depth`, so it can't break through the rim)
  const W = depth * 2;
  const avgN = (j) => {
    let mx = 0, mz = 0;
    for (const step of [1, -1]) {
      let rem = W;
      for (let i = step > 0 ? j % n : (j - 1 + n) % n, c = 0; rem > 0 && c < n; c++, i = (i + step + n) % n) {
        const wgt = Math.min(U[i + 1] - U[i], rem);
        mx += norm[i][0] * wgt; mz += norm[i][1] * wgt; rem -= wgt;
      }
    }
    return [mx / (2 * W), mz / (2 * W)];
  };
  const Q = [];
  for (let j = 0; j <= n; j++) {
    if (j < jA || j > jB + 1) { Q.push(R[j]); continue; }
    const [mx, mz] = avgN(j);
    Q.push([R[j][0] - mx * depth, R[j][1] - mz * depth]);
  }
  // keep-out zones: at a sharp point (a star tip, the bottom of a heart) the
  // board is thinner than two cuts, so no letters within reach of it
  const keepOut = new C.Paths();
  for (let j = 0; j <= n; j++) {
    if (U[j] < S - w / 2 - 20 || U[j] > S + w / 2 + 20) continue;
    const mag = Math.hypot(...avgN(j));
    if (mag > 0.62) continue; // gentler than ~100° — fine
    const X = (depth + 0.5) / Math.max(0.15, mag) + 1;
    keepOut.push(toPath([[U[j] - X, frame.y0 - 5], [U[j] + X, frame.y0 - 5], [U[j] + X, frame.y1 + 5], [U[j] - X, frame.y1 + 5]]));
  }

  // ── cut the letters out of it ──
  const tcx = (tx0 + tx1) / 2, tcy = (ty0 + ty1) / 2;
  const place = ([x, y]) => [S + (x - tcx) * k, vc + (y - tcy) * k];
  const bool = (type, subj, clip, fill) => {
    const c = new C.Clipper();
    c.AddPaths(subj, C.PolyType.ptSubject, true);
    if (clip) c.AddPaths(clip, C.PolyType.ptClip, true);
    const tree = new C.PolyTree();
    c.Execute(type, tree, fill, C.PolyFillType.pftNonZero);
    return tree;
  };
  const co = new C.ClipperOffset(2, 0.02 * SCALE);
  co.AddPaths([board.outer, ...board.holes].map((r) => toPath(r)), C.JoinType.jtMiter, C.EndType.etClosedPolygon);
  const safe = new C.Paths();
  co.Execute(safe, -MARGIN * SCALE);
  if (!safe.length) return { geometry, note: 'engraving skipped (no room)' };
  const glyphPaths = glyphRings.map((r) => toPath(r.map(place)));
  const room = keepOut.length ? C.Clipper.PolyTreeToPaths(bool(C.ClipType.ctDifference, safe, keepOut, C.PolyFillType.pftNonZero)) : safe;
  if (!room.length) return { geometry, note: 'engraving skipped — no room for the name on that corner, drag it along' };
  const cut = bool(C.ClipType.ctIntersection, glyphPaths, room, C.PolyFillType.pftEvenOdd);
  const areaSum = (paths) => Math.abs(paths.reduce((a, p) => a + C.Clipper.Area(p), 0));
  const kept = areaSum(C.Clipper.PolyTreeToPaths(cut));
  const whole = areaSum(C.Clipper.PolyTreeToPaths(bool(C.ClipType.ctUnion, glyphPaths, null, C.PolyFillType.pftEvenOdd)));
  if (!(kept > 0)) return { geometry, note: 'engraving skipped — no room for the name there, drag it elsewhere' };
  const clipped = kept < whole * 0.985 ? ' · part of the name is cut off there — drag it clear' : '';
  const grow = new C.ClipperOffset(2, 0.02 * SCALE);
  grow.AddPaths(C.Clipper.PolyTreeToPaths(cut), C.JoinType.jtRound, C.EndType.etClosedPolygon);
  const tree = new C.PolyTree();
  grow.Execute(tree, 0.04 * SCALE);

  const stripOf = (uu) => {
    let lo = jA, hi = jB;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (U[m] <= uu) lo = m; else hi = m - 1; }
    return lo;
  };
  const positions = Array.from(pos.array);
  const vmap = new Map();
  for (let v = 0; v < pos.count; v++) {
    const kk = `${Math.round(pos.getX(v) * 1e4)},${Math.round(pos.getY(v) * 1e4)},${Math.round(pos.getZ(v) * 1e4)}`;
    if (!vmap.has(kk)) vmap.set(kk, v);
  }
  // 2D point at a depth → vertex index (welded to what is already there)
  const vert = ([uu, y], deep) => {
    const j = stripOf(uu);
    const A = deep ? Q : R;
    let x, z;
    if (uu === U[j]) [x, z] = A[j];
    else if (uu === U[j + 1]) [x, z] = A[j + 1];
    else {
      const t = (uu - U[j]) / (U[j + 1] - U[j]);
      x = A[j][0] + (A[j + 1][0] - A[j][0]) * t;
      z = A[j][1] + (A[j + 1][1] - A[j][1]) * t;
    }
    const kk = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let i = vmap.get(kk);
    if (i === undefined) { i = positions.length / 3; positions.push(x, y, z); vmap.set(kk, i); }
    return i;
  };
  // where an edge crosses a fold: the same point whichever triangle asks
  const crossAt = (p, q, uf) => {
    if (p[0] > q[0] || (p[0] === q[0] && p[1] > q[1])) [p, q] = [q, p];
    return [uf, p[1] + (q[1] - p[1]) * ((uf - p[0]) / (q[0] - p[0]))];
  };
  const folds = (lo, hi) => {
    const out = [];
    for (let j = stripOf(lo) + 1; j <= jB && U[j] < hi; j++) if (U[j] > lo) out.push(U[j]);
    return out;
  };
  const push3 = (i0, i1, i2, dir, out) => {
    if (i0 === i1 || i1 === i2 || i0 === i2) return;
    const ux = positions[i1 * 3] - positions[i0 * 3], uy = positions[i1 * 3 + 1] - positions[i0 * 3 + 1], uz = positions[i1 * 3 + 2] - positions[i0 * 3 + 2];
    const vx = positions[i2 * 3] - positions[i0 * 3], vy = positions[i2 * 3 + 1] - positions[i0 * 3 + 1], vz = positions[i2 * 3 + 2] - positions[i0 * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * dir[0] + ny * dir[1] + nz * dir[2] < 0) out.push(i0, i2, i1); else out.push(i0, i1, i2);
  };
  // a flat 2D triangle, split along the folds it spans, facing outwards
  const tri = (a, b2, c, deep, out) => {
    let poly = [a, b2, c];
    const us = poly.map((p) => p[0]);
    const pieces = [];
    for (const uf of folds(Math.min(...us), Math.max(...us))) {
      const left = [], right = [];
      for (let i = 0; i < poly.length; i++) {
        const p = poly[i], q = poly[(i + 1) % poly.length];
        if (p[0] <= uf) left.push(p);
        if (p[0] >= uf) right.push(p);
        if ((p[0] < uf && q[0] > uf) || (p[0] > uf && q[0] < uf)) { const x = crossAt(p, q, uf); left.push(x); right.push(x); }
      }
      if (left.length >= 3) pieces.push(left);
      poly = right;
      if (poly.length < 3) break;
    }
    if (poly.length >= 3) pieces.push(poly);
    for (const pc of pieces) {
      const mid = pc.reduce((s, p) => s + p[0], 0) / pc.length;
      const nn = norm[stripOf(mid)];
      const ids = pc.map((p) => vert(p, deep));
      for (let i = 1; i + 1 < ids.length; i++) push3(ids[0], ids[i], ids[i + 1], [nn[0], 0, nn[1]], out);
    }
  };
  const cap = (outer, holes, deep, out) => {
    const v2 = (r) => r.map(([x, z]) => new THREE.Vector2(x, z));
    const pts = [outer, ...holes].flat();
    for (const [a, b2, c] of splitAtVertices(THREE.ShapeUtils.triangulateShape(v2(outer), holes.map(v2)), pts)) tri(pts[a], pts[b2], pts[c], deep, out);
  };
  // wall of a recess along a CCW ring; side −1 faces the ring's inside
  const band = (ring2, side, out) => {
    for (let i = 0; i < ring2.length; i++) {
      const p = ring2[i], q = ring2[(i + 1) % ring2.length];
      const wu = side * (q[1] - p[1]), wy = -side * (q[0] - p[0]);
      const stops = [p, ...folds(Math.min(p[0], q[0]), Math.max(p[0], q[0])).map((uf) => crossAt(p, q, uf)), q];
      if (p[0] > q[0]) { const mid = stops.slice(1, -1).reverse(); stops.splice(1, mid.length, ...mid); }
      for (let s = 0; s + 1 < stops.length; s++) {
        const e = stops[s], g = stops[s + 1];
        const tg = tang[stripOf((e[0] + g[0]) / 2)];
        const dir = [wu * tg[0], wy, wu * tg[1]];
        const a = vert(e, false), b2 = vert(g, false), c = vert(g, true), d = vert(e, true);
        push3(a, b2, c, dir, out);
        push3(a, c, d, dir, out);
      }
    }
  };

  const body = [], inlay = [];
  const rings = new Map();
  const ringOf = (nd) => {
    if (!rings.has(nd)) rings.set(nd, ccw(dropCollinear(fromPath(C.Clipper.CleanPolygon(nd.Contour(), 0.01 * SCALE)))));
    return rings.get(nd);
  };
  const ok = (nd) => ringOf(nd).length >= 3 && Math.abs(ringArea(ringOf(nd))) > 0.02;
  let letters = 0;
  const walk = (nd) => {
    for (const child of nd.Childs()) {
      if (!ok(child)) continue;
      const rg = ringOf(child);
      const kidRings = child.Childs().filter(ok).map((c) => ringOf(c).slice().reverse());
      if (!child.IsHole()) {
        letters++;
        cap(rg, kidRings, true, want.accent ? inlay : body); // recess floor
        band(rg, -1, body);
      } else {
        cap(rg, kidRings, false, body);                      // island inside a letter
        band(rg, 1, body);
      }
      walk(child);
    }
  };
  const top = [];
  for (const child of tree.Childs()) if (ok(child)) top.push(ringOf(child).slice().reverse());
  walk(tree);
  if (!letters) return { geometry, note: 'engraving skipped — no room for the name there, drag it elsewhere' };
  cap(board.outer, [...board.holes, ...top], false, body);

  const out = assemble(geometry, positions, patch, body, inlay);
  if (!out) return { geometry, note: 'engraving skipped — the name can’t be cut cleanly there, nudge it or try other characters' };
  lastLayout = { kind: 'wall', w, h, text };
  const shrunk = h < want.size - 0.05 ? ' (shrunk to fit)' : '';
  const capped = depth < want.depth - 0.001 ? ` (rim allows ${depth} mm)` : '';
  return {
    geometry: out,
    note: `“${text}” engraved on the ${want.side} side · letters ${+h.toFixed(1)} mm${shrunk} · ${depth} mm deep${capped}${clipped}`,
  };
}
