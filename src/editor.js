import { TILE_TYPES, DIRS, connsOf, drawTile, THEME, CHANNEL_RATIO } from './tiles.js';
import { computeHandles, convexCorners, GRIP, PADDLE } from './handles.js';

const CELL_PX = 80;
const PAD = 64;

export class Editor {
  constructor(canvas, { onChange } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.cols = 6;
    this.rows = 6;
    this.cells = new Map(); // "c,r" -> { type, rot, seq }
    this.selected = 'straight';
    this.rot = 0;
    this.hover = null;
    this.seqCounter = 0;
    this.cellMM = 32;
    this.handleMode = 'none';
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

  setCellMM(mm) { this.cellMM = mm; this.render(); }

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
    this.padL = PAD + gripPad;
    this.padT = PAD;
    const padR = PAD + gripPad;
    const padB = PAD + paddlePad;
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

  onClick(e) {
    const cell = this.cellAt(e);
    if (!cell) return;
    const k = this.key(cell[0], cell[1]);
    if (this.selected === 'eraser') {
      this.cells.delete(k);
    } else {
      const existing = this.cells.get(k);
      if (existing && existing.type === this.selected) {
        existing.rot = (existing.rot + 1) % 4; // click again → rotate
      } else {
        this.cells.set(k, { type: this.selected, rot: this.rot, seq: this.seqCounter++ });
      }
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
    for (const [c, r, type, rot] of tiles) {
      this.cells.set(this.key(c, r), { type, rot, seq: this.seqCounter++ });
    }
    this.resize();
    this.changed();
  }

  changed() {
    this.render();
    this.onChange();
  }

  // openings that face an occupied neighbor with no matching opening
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
        if (nb && !connsOf(nb.type, nb.rot)[(d + 2) % 4]) out.push([c, r, d]);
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

    // white grid lines over occupied tiles
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.5)';
    ctx.lineWidth = 1.5;
    for (const k of this.cells.keys()) {
      const [c, r] = k.split(',').map(Number);
      ctx.strokeRect(c * CELL_PX, r * CELL_PX, CELL_PX, CELL_PX);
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

  // dashed preview of grip/paddle slabs (drawn under the tiles)
  drawHandles(ctx) {
    if (this.handleMode === 'none') return;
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
