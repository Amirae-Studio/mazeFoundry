import { TILE_TYPES, DIRS, connsOf, drawTile, THEME, CHANNEL_RATIO, MAX_LEVEL, edgeLevel, sideTop } from './tiles.js';
import { computeHandles, convexCorners, boundaryEdges, GRIP, PADDLE, CUSTOM } from './handles.js';

const CELL_PX = 80;
const PAD = 64;

export class Editor {
  constructor(canvas, { onChange } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cols = 6;
    this.rows = 6;
    this.cells = new Map(); // "c,r" -> { type, rot, seq, level }
    this.selected = 'straight';
    this.paintLevel = 0; // level given to newly placed pieces
    this.rise = 2;       // bridge / tunnel roof height in levels (from params)
    this.rot = 0;
    this.hover = null;
    this.seqCounter = 0;
    this.cellMM = 32;
    this.handleMode = 'none';
    this.handleShape = 'rounded';
    this.customHandles = []; // [{ shape, c, r, d }]
    this.roundEdges = false;
    this.padL = PAD;
    this.padT = PAD;
    this.onChange = onChange || (() => {});

    canvas.addEventListener('mousemove', (e) => this.onMove(e));
    canvas.addEventListener('mouseleave', () => { this.hover = null; this.render(); });
    canvas.addEventListener('click', (e) => this.onClick(e));
    canvas.addEventListener('contextmenu', (e) => { e.preventDefault(); this.onErase(e); });
  }

  key(c, r) { return `${c},${r}`; }

  setGrid(cols, rows) {
    this.cols = cols;
    this.rows = rows;
    for (const k of [...this.cells.keys()]) {
      const [c, r] = k.split(',').map(Number);
      if (c >= cols || r >= rows) this.cells.delete(k);
    }
    this.resize();
    this.changed();
  }

  // handle padding around the board is sized in mm → px, so a new tile size
  // needs a resize, not just a redraw (otherwise grips/paddles get clipped)
  setCellMM(mm) {
    if (mm === this.cellMM) return;
    this.cellMM = mm;
    this.resize();
  }

  setRise(rise) {
    if (rise === this.rise) return;
    this.rise = rise;
    this.render();
  }

  setHandleMode(mode) {
    this.handleMode = mode;
    this.resize();
  }

  setRoundEdges(on) {
    this.roundEdges = on;
    this.render();
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const k = CELL_PX / this.cellMM; // px per mm
    const gripPad = this.handleMode === 'grips' ? Math.ceil(GRIP.ext * k) + 10 : 0;
    const paddlePad = this.handleMode === 'paddle' ? Math.ceil(PADDLE.len * k) + 10 : 0;
    const customPad = this.handleMode === 'custom' ? Math.ceil(CUSTOM.ext * k) + 12 : 0;
    this.padL = PAD + Math.max(gripPad, customPad);
    this.padT = PAD + customPad;
    const padR = PAD + Math.max(gripPad, customPad);
    const padB = PAD + Math.max(paddlePad, customPad);
    const w = this.cols * CELL_PX + this.padL + padR;
    const h = this.rows * CELL_PX + this.padT + padB;
    this.canvas.width = w * dpr;
    this.canvas.height = h * dpr;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.render();
  }

  cellAt(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left - this.padL;
    const y = e.clientY - rect.top - this.padT;
    const c = Math.floor(x / CELL_PX);
    const r = Math.floor(y / CELL_PX);
    if (c < 0 || r < 0 || c >= this.cols || r >= this.rows) return null;
    return [c, r];
  }

  onMove(e) {
    const cell = this.cellAt(e);
    const prev = this.hover;
    this.hover = cell;
    if (String(prev) !== String(cell)) this.render();
  }

  // centre of a boundary-edge marker in board px, offset outward from the wall
  edgeMarker(edge) {
    const [ox, oz] = DIRS[edge.d];
    return {
      x: (edge.c + 0.5 + ox * 0.5) * CELL_PX + ox * 16,
      y: (edge.r + 0.5 + oz * 0.5) * CELL_PX + oz * 16,
    };
  }

  markerAt(e) {
    const rect = this.canvas.getBoundingClientRect();
    const px = e.clientX - rect.left - this.padL;
    const py = e.clientY - rect.top - this.padT;
    for (const edge of boundaryEdges(this.cells)) {
      const m = this.edgeMarker(edge);
      if (Math.hypot(px - m.x, py - m.y) <= 14) return edge;
    }
    return null;
  }

  onClick(e) {
    if (this.handleMode === 'custom') {
      const hit = this.markerAt(e);
      if (hit) {
        const idx = this.customHandles.findIndex((h) => h.c === hit.c && h.r === hit.r && h.d === hit.d);
        if (idx >= 0) this.customHandles.splice(idx, 1);
        else this.customHandles.push({ shape: this.handleShape, c: hit.c, r: hit.r, d: hit.d });
        this.changed();
        return;
      }
    }
    const cell = this.cellAt(e);
    if (!cell) return;
    const k = this.key(cell[0], cell[1]);
    const existing = this.cells.get(k);
    if (e.shiftKey) {
      if (!existing) return;
      existing.level = this.paintLevel; // shift-click → repaint level only
    } else if (this.selected === 'eraser') {
      this.cells.delete(k);
    } else if (existing && existing.type === this.selected) {
      // click again → take the current level, or rotate if it already has it
      if ((existing.level || 0) !== this.paintLevel) existing.level = this.paintLevel;
      else existing.rot = (existing.rot + 1) % 4;
    } else {
      this.cells.set(k, { type: this.selected, rot: this.rot, seq: this.seqCounter++, level: this.paintLevel });
    }
    this.changed();
  }

  onErase(e) {
    const cell = this.cellAt(e);
    if (!cell) return;
    this.cells.delete(this.key(cell[0], cell[1]));
    this.changed();
  }

  rotateSelection() {
    this.rot = (this.rot + 1) % 4;
    this.render();
  }

  clear() {
    this.cells.clear();
    this.seqCounter = 0;
    this.changed();
  }

  load(cols, rows, tiles) {
    this.cols = cols;
    this.rows = rows;
    this.cells.clear();
    this.seqCounter = 0;
    for (let [c, r, type, rot, level] of tiles) {
      // saved / shared designs are untrusted: skip tiles outside the grid
      if (!TILE_TYPES[type] || !Number.isInteger(c) || !Number.isInteger(r)) continue;
      if (c < 0 || r < 0 || c >= cols || r >= rows) continue;
      rot = ((Math.round(+rot) || 0) % 4 + 4) % 4;
      const lv = Math.max(0, Math.min(MAX_LEVEL, Math.round(+level || 0)));
      this.cells.set(this.key(c, r), { type, rot, seq: this.seqCounter++, level: lv });
    }
    this.resize();
    this.changed();
  }

  changed() {
    // drop custom handles whose wall no longer exists (tile erased / covered)
    this.customHandles = this.customHandles.filter((h) =>
      this.cells.has(this.key(h.c, h.r)) &&
      !this.cells.has(this.key(h.c + DIRS[h.d][0], h.r + DIRS[h.d][1]))
    );
    this.render();
    this.onChange();
  }

  // openings that face an occupied neighbor with no matching opening, or
  // whose path meets the neighbour at a different height level
  mismatches() {
    const out = [];
    for (const [k, cell] of this.cells) {
      const [c, r] = k.split(',').map(Number);
      const conns = connsOf(cell.type, cell.rot);
      for (let d = 0; d < 4; d++) {
        if (!conns[d]) continue;
        const nc = c + DIRS[d][0];
        const nr = r + DIRS[d][1];
        const nb = this.cells.get(this.key(nc, nr));
        const od = (d + 2) % 4;
        if (nb && (!connsOf(nb.type, nb.rot)[od] || edgeLevel(cell, d, this.rise) !== edgeLevel(nb, od, this.rise))) {
          out.push([c, r, d]);
        }
      }
    }
    return out;
  }

  render() {
    const { ctx } = this;
    const w = this.cols * CELL_PX;
    const h = this.rows * CELL_PX;
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.save();
    ctx.translate(this.padL, this.padT);

    this.drawHandles(ctx);

    // empty-cell dashed grid
    ctx.strokeStyle = 'rgba(31, 58, 46, 0.13)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 5]);
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        if (!this.cells.has(this.key(c, r))) {
          ctx.strokeRect(c * CELL_PX + 0.5, r * CELL_PX + 0.5, CELL_PX - 1, CELL_PX - 1);
        }
      }
    }
    ctx.setLineDash([]);

    // start-tile numbering (placement order)
    const starts = [...this.cells.entries()]
      .filter(([, v]) => v.type === 'start')
      .sort((a, b) => a[1].seq - b[1].seq);
    const startRank = new Map(starts.map(([k], i) => [k, String(i + 1)]));

    // tiles
    for (const [k, cell] of this.cells) {
      const [c, r] = k.split(',').map(Number);
      const label = cell.type === 'trap' ? '×' : startRank.get(k);
      drawTile(ctx, cell.type, cell.rot, c * CELL_PX, r * CELL_PX, CELL_PX, { label });
    }

    this.drawElevation(ctx);

    // white grid lines over occupied tiles
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
    ctx.lineWidth = 1.5;
    for (const k of this.cells.keys()) {
      const [c, r] = k.split(',').map(Number);
      ctx.strokeRect(c * CELL_PX, r * CELL_PX, CELL_PX, CELL_PX);
    }

    for (const [k, cell] of this.cells) {
      const [c, r] = k.split(',').map(Number);
      this.drawLevelBadge(ctx, cell, c, r);
    }

    // rounded silhouette corners: punch out the wedge between corner and arc
    if (this.roundEdges) {
      const shoulder = (this.cellMM / 2) * (1 - CHANNEL_RATIO);
      const Rpx = Math.min(6, shoulder * 0.7) * (CELL_PX / this.cellMM);
      ctx.save();
      ctx.globalCompositeOperation = 'destination-out';
      for (const cc of convexCorners(this.cells)) {
        const cx = cc.X * CELL_PX;
        const cz = cc.Z * CELL_PX;
        const ax = cx + cc.sx * Rpx;
        const az = cz + cc.sz * Rpx;
        const a1 = Math.atan2(cz - az, cx + cc.sx * Rpx - ax); // tangent on the horizontal edge
        const a2 = Math.atan2(cz + cc.sz * Rpx - az, cx - ax); // tangent on the vertical edge
        let da = a2 - a1;
        while (da > Math.PI) da -= Math.PI * 2;
        while (da < -Math.PI) da += Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(cx, cz);
        ctx.lineTo(cx + cc.sx * Rpx, cz);
        for (let t = 0; t <= 10; t++) {
          const a = a1 + da * (t / 10);
          ctx.lineTo(ax + Rpx * Math.cos(a), az + Rpx * Math.sin(a));
        }
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }

    // mismatch ticks
    ctx.strokeStyle = '#e8502f';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    for (const [c, r, d] of this.mismatches()) {
      const cx = c * CELL_PX + CELL_PX / 2;
      const cy = r * CELL_PX + CELL_PX / 2;
      const ex = cx + DIRS[d][0] * CELL_PX / 2;
      const ey = cy + DIRS[d][1] * CELL_PX / 2;
      ctx.beginPath();
      if (d % 2 === 0) { // N/S edge → horizontal tick
        ctx.moveTo(ex - 10, ey);
        ctx.lineTo(ex + 10, ey);
      } else {
        ctx.moveTo(ex, ey - 10);
        ctx.lineTo(ex, ey + 10);
      }
      ctx.stroke();
    }

    // custom handle outlines + edge toggles (over the tiles)
    if (this.handleMode === 'custom') this.drawCustomHandles(ctx);

    // hover ghost
    if (this.hover) {
      const [c, r] = this.hover;
      const px = c * CELL_PX;
      const py = r * CELL_PX;
      if (this.selected === 'eraser') {
        ctx.strokeStyle = '#e8502f';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([6, 5]);
        ctx.strokeRect(px + 2, py + 2, CELL_PX - 4, CELL_PX - 4);
        ctx.setLineDash([]);
      } else if (!this.cells.has(this.key(c, r))) {
        drawTile(ctx, this.selected, this.rot, px, py, CELL_PX, { alpha: 0.55 });
        this.drawLevelBadge(ctx, { type: this.selected, rot: this.rot, level: this.paintLevel }, c, r);
        ctx.strokeStyle = 'rgba(31, 58, 46, 0.55)';
        ctx.lineWidth = 2;
        ctx.setLineDash([6, 5]);
        ctx.strokeRect(px + 1.5, py + 1.5, CELL_PX - 3, CELL_PX - 3);
        ctx.setLineDash([]);
      }
    }

    // dimension annotations (drafting style)
    this.drawDims(ctx, w, h);
    ctx.restore();
  }

  // Height cues: a white wash that brightens with level (graded across
  // ramps), and a soft shadow cast onto the lower side of every step.
  drawElevation(ctx) {
    const wash = (lv) => `rgba(255, 255, 255, ${Math.min(0.3, lv * 0.075)})`;
    for (const [k, cell] of this.cells) {
      const [c, r] = k.split(',').map(Number);
      const t = TILE_TYPES[cell.type];
      const lv = cell.level || 0;
      const x = c * CELL_PX, y = r * CELL_PX;
      if (t.ramp) {
        const [ux, uy] = DIRS[cell.rot];
        const mx = x + CELL_PX / 2, my = y + CELL_PX / 2;
        const gr = ctx.createLinearGradient(
          mx - (ux * CELL_PX) / 2, my - (uy * CELL_PX) / 2,
          mx + (ux * CELL_PX) / 2, my + (uy * CELL_PX) / 2
        );
        gr.addColorStop(0, wash(lv));
        gr.addColorStop(1, wash(lv + 1));
        ctx.fillStyle = gr;
      } else {
        const top = t.bridge || t.tunnel ? lv + this.rise : lv;
        if (top <= 0) continue;
        ctx.fillStyle = wash(top);
      }
      ctx.fillRect(x, y, CELL_PX, CELL_PX);
    }

    for (const [k, cell] of this.cells) {
      const [c, r] = k.split(',').map(Number);
      for (let d = 0; d < 4; d++) {
        const [dx, dy] = DIRS[d];
        const nb = this.cells.get(this.key(c + dx, r + dy));
        if (!nb) continue;
        const drop = sideTop(cell, d, this.rise) - sideTop(nb, (d + 2) % 4, this.rise);
        if (drop <= 0.01) continue;
        const w = 5 + Math.min(3, drop) * 4;
        const ex = (c + 0.5 + dx * 0.5) * CELL_PX; // edge midpoint
        const ey = (r + 0.5 + dy * 0.5) * CELL_PX;
        const gr = ctx.createLinearGradient(ex, ey, ex + dx * w, ey + dy * w);
        gr.addColorStop(0, 'rgba(16, 26, 22, 0.32)');
        gr.addColorStop(1, 'rgba(16, 26, 22, 0)');
        ctx.fillStyle = gr;
        if (dx !== 0) ctx.fillRect(Math.min(ex, ex + dx * w), r * CELL_PX, w, CELL_PX);
        else ctx.fillRect(c * CELL_PX, Math.min(ey, ey + dy * w), CELL_PX, w);
        // crisp lip along the top of the step
        ctx.strokeStyle = 'rgba(16, 26, 22, 0.38)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        if (dx !== 0) { ctx.moveTo(ex, r * CELL_PX); ctx.lineTo(ex, (r + 1) * CELL_PX); }
        else { ctx.moveTo(c * CELL_PX, ey); ctx.lineTo((c + 1) * CELL_PX, ey); }
        ctx.stroke();
      }
    }
  }

  // small level tag in the tile's top-right corner
  drawLevelBadge(ctx, cell, c, r) {
    const t = TILE_TYPES[cell.type];
    const lv = cell.level || 0;
    const text = t.ramp ? `${lv}→${lv + 1}`
      : t.bridge || t.tunnel ? `${lv}/${lv + this.rise}`
      : lv > 0 ? `L${lv}` : '';
    if (!text) return;
    ctx.save();
    ctx.font = '700 10px "Fragment Mono", monospace';
    const w = ctx.measureText(text).width + 8;
    const x = (c + 1) * CELL_PX - w - 4;
    const y = r * CELL_PX + 4;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, 15, 5);
    ctx.fill();
    ctx.fillStyle = THEME.labelBase;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + w / 2, y + 8);
    ctx.restore();
  }

  // custom mode: dashed shape outlines on placed edges + ⊕ toggles on the rest
  drawCustomHandles(ctx) {
    const k = CELL_PX / this.cellMM;
    const placed = new Map(this.customHandles.map((h) => [`${h.c},${h.r},${h.d}`, h]));

    for (const edge of boundaryEdges(this.cells)) {
      const h = placed.get(`${edge.c},${edge.r},${edge.d}`);
      const [ox, oz] = DIRS[edge.d];
      const ex = (edge.c + 0.5 + ox * 0.5) * CELL_PX;
      const ey = (edge.r + 0.5 + oz * 0.5) * CELL_PX;

      if (h) {
        ctx.save();
        ctx.translate(ex, ey);
        ctx.rotate(Math.atan2(oz, ox)); // local +x = outward
        ctx.fillStyle = `rgba(${THEME.base.join(', ')}, 0.10)`;
        ctx.strokeStyle = THEME.labelBase;
        ctx.lineWidth = 2;
        ctx.setLineDash([7, 5]);
        ctx.beginPath();
        const extPx = CUSTOM.ext * k;
        const half = (this.cellMM * CUSTOM.spanRatio / 2) * k;
        if (h.shape === 'cyl' || h.shape === 'sphere') {
          const R = (h.shape === 'cyl'
            ? Math.min(CUSTOM.cylR, this.cellMM * 0.42)
            : Math.min(CUSTOM.sphereR, this.cellMM * 0.45)) * k;
          ctx.arc(R * (h.shape === 'cyl' ? 0.7 : 0.6), 0, R, 0, Math.PI * 2);
        } else if (h.shape === 'tab') {
          ctx.moveTo(0, -half);
          ctx.lineTo(extPx - half, -half);
          ctx.arc(extPx - half, 0, half, -Math.PI / 2, Math.PI / 2);
          ctx.lineTo(0, half);
          ctx.closePath();
        } else {
          ctx.roundRect(0, -half, extPx, half * 2, h.shape === 'bar' ? 2 : CUSTOM.cornerR * k);
        }
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      // toggle marker (⊕ to add, − to remove)
      const mx = ex + ox * 16;
      const my = ey + oz * 16;
      ctx.save();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(mx, my, 9, 0, Math.PI * 2);
      ctx.fillStyle = h ? THEME.labelBase : '#fff';
      ctx.fill();
      ctx.strokeStyle = THEME.labelBase;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.strokeStyle = h ? '#fff' : THEME.labelBase;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(mx - 4, my);
      ctx.lineTo(mx + 4, my);
      if (!h) {
        ctx.moveTo(mx, my - 4);
        ctx.lineTo(mx, my + 4);
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  // dashed preview of grip/paddle slabs (drawn under the tiles)
  drawHandles(ctx) {
    if (this.handleMode === 'none' || this.handleMode === 'custom') return;
    const k = CELL_PX / this.cellMM;
    const rects = [];
    for (const p of computeHandles(this.cells, this.handleMode, this.cellMM)) {
      if (p.kind === 'grip') {
        const x = (p.side === 'W' ? p.x - GRIP.ext : p.x) * k;
        rects.push([x, (p.zc - p.span / 2) * k, GRIP.ext * k, p.span * k, Math.min(GRIP.cornerR, p.span / 2 - 1) * k]);
      } else {
        rects.push([(p.xc - p.width / 2) * k, p.z * k, p.width * k, PADDLE.len * k, Math.min(PADDLE.cornerR, p.width / 2 - 1) * k]);
      }
    }
    ctx.save();
    ctx.fillStyle = `rgba(${THEME.base.join(', ')}, 0.10)`;
    ctx.strokeStyle = THEME.labelBase;
    ctx.lineWidth = 2;
    ctx.setLineDash([7, 5]);
    for (const [x, y, w, h, r] of rects) {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  drawDims(ctx, w, h) {
    const mint = THEME.labelBase;
    ctx.strokeStyle = mint;
    ctx.fillStyle = mint;
    ctx.lineWidth = 1.4;
    ctx.font = '11px "Fragment Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';

    const arrow = (x, y, dir) => { // dir: unit vector the arrowhead points toward
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - dir[0] * 8 - dir[1] * 3.5, y - dir[1] * 8 + dir[0] * 3.5);
      ctx.lineTo(x - dir[0] * 8 + dir[1] * 3.5, y - dir[1] * 8 - dir[0] * 3.5);
      ctx.closePath();
      ctx.fill();
    };

    // top: width
    const ty = -26;
    ctx.beginPath();
    ctx.moveTo(0, ty); ctx.lineTo(w, ty);
    ctx.moveTo(0, ty - 6); ctx.lineTo(0, ty + 6);
    ctx.moveTo(w, ty - 6); ctx.lineTo(w, ty + 6);
    ctx.stroke();
    arrow(0, ty, [-1, 0]);
    arrow(w, ty, [1, 0]);
    ctx.fillText(`${this.cols * this.cellMM} mm`, w / 2, ty - 6);

    // right: height (pushed out past the east grip when grips are on)
    const rx = w + (this.handleMode === 'grips' ? Math.ceil(GRIP.ext * CELL_PX / this.cellMM) + 30 : 26);
    ctx.beginPath();
    ctx.moveTo(rx, 0); ctx.lineTo(rx, h);
    ctx.moveTo(rx - 6, 0); ctx.lineTo(rx + 6, 0);
    ctx.moveTo(rx - 6, h); ctx.lineTo(rx + 6, h);
    ctx.stroke();
    arrow(rx, 0, [0, -1]);
    arrow(rx, h, [0, 1]);
    ctx.save();
    ctx.translate(rx + 8, h / 2);
    ctx.rotate(Math.PI / 2);
    ctx.fillText(`${this.rows * this.cellMM} mm`, 0, 0);
    ctx.restore();
  }
}
