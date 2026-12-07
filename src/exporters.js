// Mesh serialisers shared by the standalone downloads and the MakerLab export.
//
// Input is the indexed export geometry from mesh.js / labyrinth.js: three.js
// Y-up, millimetres, with two groups (materialIndex 0 = body, 1 = groove or
// floor). Slicers expect Z-up with the build plate on XY, so every vertex is
// written as (x, −z, y) — a proper rotation, so triangle winding is preserved.

import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// The ball that rolls through the maze, as a printable solid sitting on the
// bed (y from 0 to d). Welded so the sphere's seam and poles are closed.
export function ballGeometry(d) {
  const g = new THREE.SphereGeometry(d / 2, 64, 40);
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  const welded = mergeVertices(g, 1e-4);
  welded.translate(0, d / 2, 0);
  return welded;
}

const zUp = (pos, i) => [pos.getX(i), -pos.getZ(i), pos.getY(i)];

// Where the ball goes when it shares a file with the board: on the bed,
// 10 mm clear of the board's right-hand edge. Returns a moved copy.
export function ballBeside(ball, board) {
  board.computeBoundingBox();
  ball.computeBoundingBox();
  const g = ball.clone();
  g.translate(board.boundingBox.max.x + 10 - ball.boundingBox.min.x, 0, 0);
  return g;
}

// Binary STL, Z-up. Returns an ArrayBuffer. Pass an array to write several
// solids into one file (slicers can split them back into objects).
export function toSTL(geometry) {
  if (Array.isArray(geometry)) {
    const parts = geometry.map((g) => new Uint8Array(toSTL(g)));
    const count = parts.reduce((n, p) => n + new DataView(p.buffer).getUint32(80, true), 0);
    const out = new Uint8Array(84 + count * 50);
    out.set(parts[0].subarray(0, 80));
    new DataView(out.buffer).setUint32(80, count, true);
    let o = 84;
    for (const p of parts) { out.set(p.subarray(84), o); o += p.length - 84; }
    return out.buffer;
  }
  const pos = geometry.attributes.position;
  const index = geometry.index;
  const triCount = (index ? index.count : pos.count) / 3;
  const buf = new ArrayBuffer(84 + triCount * 50);
  const dv = new DataView(buf);
  const header = 'Maze Foundry';
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, triCount, true);

  let o = 84;
  for (let t = 0; t < triCount; t++) {
    const ia = index ? index.getX(t * 3) : t * 3;
    const ib = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const ic = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    const a = zUp(pos, ia), b = zUp(pos, ib), c = zUp(pos, ic);
    // facet normal
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    for (const v of [nx, ny, nz, ...a, ...b, ...c]) { dv.setFloat32(o, v, true); o += 4; }
    dv.setUint16(o, 0, true);
    o += 2;
  }
  return buf;
}

const num = (v) => String(+v.toFixed(4));
const mtlName = (s) => s.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'mat';

// OBJ + MTL, Z-up. `materials` is [{ role, name, hex }] indexed by group
// materialIndex. The board is ONE watertight object whose faces switch
// material with `usemtl` (same layout as MakerLab's two-colour sample) —
// splitting body and grooves into separate objects would leave each half an
// open, non-manifold shell in the slicer. With a single material every group
// collapses onto it.
export function toOBJ(geometry, materials, mtlFile = 'model.mtl', objectName = 'maze') {
  const pos = geometry.attributes.position;
  const index = geometry.index;
  const names = materials.map((m, i) => `${mtlName(m.role || `mat${i}`)}_${mtlName(m.name)}`);

  const lines = ['# Maze Foundry', `mtllib ${mtlFile}`, `o ${objectName}`];
  for (let i = 0; i < pos.count; i++) {
    const [x, y, z] = zUp(pos, i);
    lines.push(`v ${num(x)} ${num(y)} ${num(z)}`);
  }

  const groups = geometry.groups.length
    ? geometry.groups
    : [{ start: 0, count: index ? index.count : pos.count, materialIndex: 0 }];
  let active = null;
  for (const g of groups) {
    const m = Math.min(g.materialIndex ?? 0, materials.length - 1);
    if (m !== active) { lines.push(`usemtl ${names[m]}`); active = m; }
    for (let i = g.start; i < g.start + g.count; i += 3) {
      const a = (index ? index.getX(i) : i) + 1;
      const b = (index ? index.getX(i + 1) : i + 1) + 1;
      const c = (index ? index.getX(i + 2) : i + 2) + 1;
      lines.push(`f ${a} ${b} ${c}`);
    }
  }

  const mtl = materials
    .map((m, i) => {
      const h = m.hex.replace('#', '');
      const kd = [0, 2, 4].map((k) => (parseInt(h.slice(k, k + 2), 16) / 255).toFixed(4)).join(' ');
      return `newmtl ${names[i]}\nKd ${kd}`;
    })
    .join('\n\n');

  return { obj: new TextEncoder().encode(lines.join('\n') + '\n').buffer, mtl: mtl + '\n' };
}

// Browser download for the standalone site. Revoking the URL in the same tick
// as click() can cancel the download in some browsers, so defer it.
export function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
