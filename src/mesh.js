import * as THREE from 'three';
import { makeTileQ, DIRS } from './tiles.js';
import { computeHandles, convexCorners, GRIP, PADDLE } from './handles.js';

// Builds a watertight maze block: a heightfield top surface with channels carved
// as sphere-swept grooves (circular cross-section → marble rolls smoothly),
// vertical perimeter walls and a flat bottom. All units are millimetres.
//
// Channel shape comes from the tile signed-distance field q (see tiles.js), so
// junction plazas and corner fillets match the 2D editor exactly. The groove
// cross-section is a sphere sweep of radius rc (marble radius + clearance)
// whose lowest point sits `g` below the top surface: with wall distance
// b = −q, the effective centerline distance is de = halfW − b and
//   depth = sqrt(rc² − de²) − (rc − g),  flat (depth g) where b ≥ halfW.
//
// The geometry is two-colour: triangles are split into two index groups —
// materialIndex 0 = body (uncarved top, walls, bottom, handles) and
// materialIndex 1 = groove (any carved top surface). The viewer renders the
// groups with two materials and the 3MF export maps them to two filaments.

// Resolved groove profile for a parameter set (shared with the cross-section
// illustration so the diagram shows exactly what will be carved).
export function grooveSpec(params) {
  const s = params.cellMM / 2;
  const rb = params.marbleD / 2;

  let rc = rb + 1.6; // groove sphere radius: clearance so the marble rides freely
  let g = Math.min(params.grooveDepth, rc - 0.6);
  let halfW = Math.sqrt(rc * rc - (rc - g) * (rc - g));
  const maxHalfW = s * 0.46; // keep some tile shoulder
  for (let i = 0; i < 60 && halfW > maxHalfW; i++) {
    rc *= 0.96;
    g = Math.min(g, rc - 0.6);
    halfW = Math.sqrt(rc * rc - (rc - g) * (rc - g));
  }

  let chamberR = s * 0.34; // dish = disc SDF, so dish radius = chamberR + halfW
  chamberR = Math.min(chamberR, s - halfW - 1);

  return { s, rb, rc, g, halfW, chamberR };
}

export function buildMazeMesh(cells, params) {
  const { cellMM, baseH } = params;
  const { s, rb, rc, g, halfW, chamberR } = grooveSpec(params);

  // per-cell shape field in board mm coordinates (plan: x east, y south)
  const geom = { s, wHalf: halfW, dishR: chamberR + halfW };
  const parsed = new Map();
  for (const [k, cell] of cells) {
    const [c, r] = k.split(',').map(Number);
    parsed.set(k, {
      c, r, cell,
      ccx: (c + 0.5) * cellMM,
      ccy: (r + 0.5) * cellMM,
      qf: makeTileQ(cell.type, cell.rot, geom),
    });
  }

  const heightAt = (p, x, y) => {
    const q = p.qf(x - p.ccx, y - p.ccy);
    if (q >= 0) return baseH;          // solid shoulder
    const de = halfW + q;              // effective centerline distance
    if (de <= 0) return baseH - g;     // flat floor (plazas, dishes)
    return baseH - (Math.sqrt(rc * rc - de * de) - (rc - g));
  };

  // sampling resolution per cell edge
  const N = Math.max(20, Math.min(44, Math.round(cellMM / 0.8)));

  // ── rounded silhouette corners ──
  // Convex corners of the footprint are rounded by radially projecting samples
  // in the corner-cut region onto an arc of radius R. R stays below the channel
  // shoulder, so the cut region is always solid — grooves are never touched.
  // Walls and bottom reuse the warped top samples, so they follow the arc.
  const R = params.roundEdges ? Math.min(6, (s - halfW) * 0.7) : 0;
  const cornerCuts = new Map(); // "c,r" -> [{ax, az, sx, sz}] arc centers, mm
  if (R > 0.5) {
    for (const cc of convexCorners(cells)) {
      const key = `${cc.c},${cc.r}`;
      if (!cornerCuts.has(key)) cornerCuts.set(key, []);
      cornerCuts.get(key).push({
        ax: cc.X * cellMM + cc.sx * R,
        az: cc.Z * cellMM + cc.sz * R,
        sx: cc.sx,
        sz: cc.sz,
      });
    }
  }
  const warp = (cellKey, x, y) => {
    const list = cornerCuts.get(cellKey);
    if (!list) return [x, y];
    for (const cc of list) {
      const dx = x - cc.ax, dy = y - cc.az;
      if (dx * cc.sx > 0 || dy * cc.sz > 0) continue;               // toward the corner only
      if (Math.abs(dx) > R + 1e-6 || Math.abs(dy) > R + 1e-6) continue; // corner square only
      const len = Math.hypot(dx, dy);
      if (len <= R) continue;
      return [cc.ax + (dx * R) / len, cc.az + (dy * R) / len];
    }
    return [x, y];
  };

  const positions = [];
  const bodyIdx = [];   // material 0
  const grooveIdx = []; // material 1
  const pushVert = (x, y, z) => { positions.push(x, y, z); return positions.length / 3 - 1; };

  // ── top surface (welded across cells) ──
  const topIdx = new Map(); // "gx,gy" -> vertex index
  const topOf = (gx, gy) => topIdx.get(`${gx},${gy}`);

  for (const p of parsed.values()) {
    const { c, r } = p;
    const cellKey = `${c},${r}`;
    for (let j = 0; j <= N; j++) {
      for (let i = 0; i <= N; i++) {
        const gx = c * N + i;
        const gy = r * N + j;
        const key = `${gx},${gy}`;
        if (topIdx.has(key)) continue;
        const [x, y] = warp(cellKey, c * cellMM + (i / N) * cellMM, r * cellMM + (j / N) * cellMM);
        topIdx.set(key, pushVert(x, heightAt(p, x, y), y));
      }
    }
  }
  const carvedEps = baseH - 1e-3;
  for (const { c, r } of parsed.values()) {
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const a = topOf(c * N + i, r * N + j);
        const b = topOf(c * N + i, r * N + j + 1);
        const cc = topOf(c * N + i + 1, r * N + j + 1);
        const dd = topOf(c * N + i + 1, r * N + j);
        // groove colour when any corner of the quad is carved below the top
        const carved =
          positions[a * 3 + 1] < carvedEps || positions[b * 3 + 1] < carvedEps ||
          positions[cc * 3 + 1] < carvedEps || positions[dd * 3 + 1] < carvedEps;
        (carved ? grooveIdx : bodyIdx).push(a, b, cc, a, cc, dd);
      }
    }
  }

  // ── perimeter walls ──
  // For each boundary edge, an ordered run of top-edge samples (p1→p2 chosen so
  // the quad strip faces outward), extruded down to y=0.
  const wallRuns = (c, r, d) => {
    const pts = [];
    for (let k = 0; k <= N; k++) {
      let gx, gy;
      if (d === 0) { gx = c * N + k; gy = r * N; }                 // N: west→east
      else if (d === 2) { gx = c * N + (N - k); gy = r * N + N; }  // S: east→west
      else if (d === 3) { gx = c * N; gy = r * N + (N - k); }      // W: south→north
      else { gx = c * N + N; gy = r * N + k; }                     // E: north→south
      pts.push(topOf(gx, gy));
    }
    return pts;
  };

  for (const { c, r } of parsed.values()) {
    for (let d = 0; d < 4; d++) {
      const nk = `${c + DIRS[d][0]},${r + DIRS[d][1]}`;
      if (parsed.has(nk)) continue;
      const run = wallRuns(c, r, d);
      let prevTop = null, prevBot = null;
      for (let k = 0; k <= N; k++) {
        const src = run[k] * 3;
        const x = positions[src], h = positions[src + 1], z = positions[src + 2];
        const ti = pushVert(x, h, z);
        const bi = pushVert(x, 0, z);
        if (k > 0) bodyIdx.push(prevBot, prevTop, ti, prevBot, ti, bi);
        prevTop = ti; prevBot = bi;
      }
    }
  }

  // ── bottom (same resolution, downward winding, welded) ──
  const botIdx = new Map();
  const botOf = (gx, gy) => {
    const key = `${gx},${gy}`;
    let v = botIdx.get(key);
    if (v == null) {
      const src = topOf(gx, gy) * 3;
      v = pushVert(positions[src], 0, positions[src + 2]);
      botIdx.set(key, v);
    }
    return v;
  };
  for (const { c, r } of parsed.values()) {
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const a = botOf(c * N + i, r * N + j);
        const b = botOf(c * N + i, r * N + j + 1);
        const cc = botOf(c * N + i + 1, r * N + j + 1);
        const dd = botOf(c * N + i + 1, r * N + j);
        bodyIdx.push(a, cc, b, a, dd, cc);
      }
    }
  }

  // ── handles / grips (body colour) ──
  // Extruded rounded slabs, full base height, overlapping the board wall by a
  // few mm (less than the channel shoulder, so they never reach a groove).
  // Their triangles are appended straight into the body group.
  const handles = computeHandles(cells, params.handleMode, cellMM);
  const overlap = Math.min(6, Math.max(2, (s - halfW) * 0.75));
  for (const h of handles) {
    const hp = handleGeometry(h, baseH, overlap).attributes.position;
    const base = positions.length / 3;
    for (let i = 0; i < hp.count; i++) positions.push(hp.getX(i), hp.getY(i), hp.getZ(i));
    for (let i = 0; i < hp.count; i += 3) bodyIdx.push(base + i, base + i + 1, base + i + 2);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(bodyIdx.concat(grooveIdx));
  geometry.addGroup(0, bodyIdx.length, 0);
  geometry.addGroup(bodyIdx.length, grooveIdx.length, 1);
  geometry.computeVertexNormals();

  // center the board footprint on the origin (keep base at y=0)
  const coords = [...parsed.values()];
  const minC = Math.min(...coords.map((p) => p.c));
  const maxC = Math.max(...coords.map((p) => p.c));
  const minR = Math.min(...coords.map((p) => p.r));
  const maxR = Math.max(...coords.map((p) => p.r));
  const ox = ((minC + maxC + 1) / 2) * cellMM;
  const oz = ((minR + maxR + 1) / 2) * cellMM;
  geometry.translate(-ox, 0, -oz);

  // marble resting in the first start chamber
  let marble = null;
  const starts = coords
    .filter((p) => p.cell.type === 'start')
    .sort((a, b) => a.cell.seq - b.cell.seq);
  if (starts.length && rb < rc) {
    const p = starts[0];
    marble = {
      x: (p.c + 0.5) * cellMM - ox,
      y: baseH - g + rb,
      z: (p.r + 0.5) * cellMM - oz,
      r: rb,
    };
  }

  return { geometry, marble, handles: handles.length, stats: { rc, g, halfW, chamberR } };
}

function roundedRectShape(x0, y0, x1, y1, r) {
  const sh = new THREE.Shape();
  sh.moveTo(x0 + r, y0);
  sh.lineTo(x1 - r, y0);
  sh.absarc(x1 - r, y0 + r, r, -Math.PI / 2, 0, false);
  sh.lineTo(x1, y1 - r);
  sh.absarc(x1 - r, y1 - r, r, 0, Math.PI / 2, false);
  sh.lineTo(x0 + r, y1);
  sh.absarc(x0 + r, y1 - r, r, Math.PI / 2, Math.PI, false);
  sh.lineTo(x0, y0 + r);
  sh.absarc(x0 + r, y0 + r, r, Math.PI, Math.PI * 1.5, false);
  return sh;
}

function handleGeometry(h, baseH, overlap) {
  let x0, x1, z0, z1, r;
  if (h.kind === 'grip') {
    if (h.side === 'W') { x0 = h.x - GRIP.ext; x1 = h.x + overlap; }
    else { x0 = h.x - overlap; x1 = h.x + GRIP.ext; }
    z0 = h.zc - h.span / 2;
    z1 = h.zc + h.span / 2;
    r = Math.min(GRIP.cornerR, h.span / 2 - 1);
  } else {
    x0 = h.xc - h.width / 2;
    x1 = h.xc + h.width / 2;
    z0 = h.z - overlap;
    z1 = h.z + PADDLE.len;
    r = Math.min(PADDLE.cornerR, h.width / 2 - 1);
  }
  // shape in (x, z-as-y), extruded along +Z, then stood up so extrusion → +Y
  let g = new THREE.ExtrudeGeometry(roundedRectShape(x0, z0, x1, z1, r), {
    depth: baseH,
    bevelEnabled: false,
    curveSegments: 24,
  });
  g.deleteAttribute('uv');
  if (g.index) g = g.toNonIndexed();
  g.rotateX(Math.PI / 2);      // (x, y, e) → (x, −e, y)
  g.translate(0, baseH, 0);    // lift so the slab spans y ∈ [0, baseH]
  return g;
}
