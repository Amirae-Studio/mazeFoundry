import { grooveSpec } from './mesh.js';

// Live side-view (cross-section) of one groove, drawn below the 2D editor so
// the fabrication numbers — base height, groove depth, marble Ø — are visible
// as real geometry. Uses the exact same profile math as the mesh builder.

const INK = '#1f3a2e';
const INK_SOFT = '#5c7266';
const rgbStr = (a) => `rgb(${a[0]}, ${a[1]}, ${a[2]})`;

export function drawXSection(canvas, params, colors) {
  const W = 470, H = 132;
  const dpr = 2;
  canvas.width = W * dpr;
  canvas.height = H * dpr;
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  const { rc, g, halfW, rb } = grooveSpec(params);
  const baseH = params.baseH;

  const slabW = Math.max(halfW * 2 + 26, params.cellMM * 1.35); // mm shown
  const marbleTop = baseH - g + 2 * rb;
  const totalMM = Math.max(baseH, marbleTop) + 3;
  const k = Math.min(3.6, (H - 30) / totalMM, (W - 190) / slabW);

  const cx = W * 0.47;
  const y0 = H - 14;                // slab bottom
  const topY = y0 - baseH * k;      // slab top
  const xL = cx - (slabW / 2) * k;
  const xR = cx + (slabW / 2) * k;

  const depthAt = (dmm) => Math.sqrt(Math.max(rc * rc - dmm * dmm, 0)) - (rc - g);

  // slab silhouette with the groove notch carved out of the top edge
  const groovePts = [];
  const STEPS = 48;
  for (let i = 0; i <= STEPS; i++) {
    const dmm = -halfW + (i / STEPS) * halfW * 2;
    groovePts.push([cx + dmm * k, topY + depthAt(dmm) * k]);
  }

  ctx.beginPath();
  ctx.moveTo(xL, y0);
  ctx.lineTo(xL, topY);
  ctx.lineTo(groovePts[0][0], topY);
  for (const [px, py] of groovePts) ctx.lineTo(px, py);
  ctx.lineTo(xR, topY);
  ctx.lineTo(xR, y0);
  ctx.closePath();
  ctx.fillStyle = rgbStr(colors.body);
  ctx.fill();
  ctx.strokeStyle = 'rgba(31, 58, 46, 0.35)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // groove surface painted in the groove colour
  ctx.beginPath();
  for (let i = 0; i < groovePts.length; i++) {
    const [px, py] = groovePts[i];
    i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
  }
  ctx.strokeStyle = rgbStr(colors.groove);
  ctx.lineWidth = 3.5;
  ctx.lineCap = 'round';
  ctx.stroke();

  // marble resting in the groove
  const my = y0 - (baseH - g + rb) * k;
  ctx.beginPath();
  ctx.arc(cx, my, rb * k, 0, Math.PI * 2);
  ctx.fillStyle = '#d4d4d0';
  ctx.fill();
  ctx.strokeStyle = 'rgba(31, 58, 46, 0.4)';
  ctx.lineWidth = 1;
  ctx.stroke();

  // ── dimension annotations ──
  ctx.font = '10px "Fragment Mono", monospace';
  ctx.strokeStyle = INK_SOFT;
  ctx.fillStyle = INK;
  ctx.lineWidth = 1.2;

  const arrowV = (x, ya, yb) => {
    ctx.beginPath();
    ctx.moveTo(x, ya); ctx.lineTo(x, yb);
    ctx.moveTo(x - 4, ya); ctx.lineTo(x + 4, ya);
    ctx.moveTo(x - 4, yb); ctx.lineTo(x + 4, yb);
    ctx.stroke();
  };

  // base height (left of slab)
  const bx = xL - 16;
  arrowV(bx, topY, y0);
  ctx.textAlign = 'right';
  ctx.textBaseline = 'middle';
  ctx.fillText(`base ${baseH} mm`, bx - 6, (topY + y0) / 2);

  // groove depth (right of groove)
  const gx = cx + halfW * k + 14;
  arrowV(gx, topY, topY + g * k);
  ctx.textAlign = 'left';
  ctx.fillText(`groove ${g.toFixed(1)} mm`, gx + 6, topY + (g * k) / 2);

  // marble Ø (above marble)
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  ctx.fillStyle = INK_SOFT;
  ctx.fillText(`marble Ø ${params.marbleD} mm`, cx, my - rb * k - 5);
}
