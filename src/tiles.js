// Modular tile system. Directions: 0=N, 1=E, 2=S, 3=W.
// A tile's `conns` array is its base (rot=0) openings; rotation r turns it 90°·r clockwise.
//
// Tile shapes are defined as a signed distance field q(x,y): negative inside the
// channel (cream), positive in the solid (green). Zero is the channel wall.
// The same field drives the 2D renderer and the 3D groove carving, so junction
// fillets and corner rounds are identical in both — the marble never meets a
// sharp inner corner:
//   · straight / curve — constant-width strip / arc strip
//   · 3-way / 4-way   — open plaza: solid strips on closed sides plus
//                        quarter-circle corner fillets between open sides
//   · start / trap    — chamber dish joined to a neck strip
//   · ramp            — straight strip whose surface climbs one level
//   · bridge / tunnel — a path passing under a raised roof; the bridge roof
//                        carries a second path across the top

export const DIRS = [
  [0, -1], // N
  [1, 0],  // E
  [0, 1],  // S
  [-1, 0], // W
];

export const TILE_TYPES = {
  start:      { name: 'Start / End', conns: [true, false, false, false], chamber: true, key: '1' },
  straight:   { name: 'Straight',    conns: [true, false, true, false],  key: '2' },
  curve:      { name: 'Curve',       conns: [true, true, false, false],  key: '3' },
  tee:        { name: '3 Way',       conns: [true, true, true, false],   key: '4' },
  cross:      { name: '4 Way',       conns: [true, true, true, true],    key: '5' },
  ramp:       { name: 'Ramp',        conns: [true, false, true, false],  ramp: true, key: 'u' },
  bridge:     { name: 'Bridge',      conns: [true, true, true, true],    bridge: true, key: 'b' },
  tunnel:     { name: 'Tunnel',      conns: [true, false, true, false],  tunnel: true, key: 't' },
  basin:     { name: 'Basin',       conns: [true, false, true, false],  chamber: true, key: '6' },
  roundabout: { name: 'Roundabout',  conns: [true, true, true, true],    chamber: true, key: '7' },
  deadend:    { name: 'Dead End',    conns: [true, false, false, false], stub: true, key: '8' },
  trap:       { name: 'Trap',        conns: [true, false, false, false], chamber: true, trap: true, key: '9' },
  filler:     { name: 'Filler',      conns: [false, false, false, false], solid: true, key: '0' },
};

export const TILE_ORDER = ['start', 'straight', 'curve', 'tee', 'cross', 'ramp', 'bridge', 'tunnel', 'basin', 'roundabout', 'deadend', 'trap', 'filler'];

// Visual ratios shared between the 2D editor and 3D defaults
export const CHANNEL_RATIO = 0.5;  // channel width / cell size
export const CHAMBER_RATIO = 0.81; // chamber dish diameter / cell size

// ── height levels ──
// Every tile sits on an integer level; level n's top is baseH + n·levelMM.
// A ramp climbs from its level (low end) to level + 1 in its uphill direction,
// which is its rotation (rot 0 = uphill toward N). Bridge / tunnel tiles run
// their tunnel along N–S when rot is even (E–W when odd); the roof sits
// `rise` levels above the tunnel floor — enough for the marble, headroom and
// a printable roof under the bridge's own groove.
export const MAX_LEVEL = 4;
export const TUNNEL_CLEAR = 2;  // mm of headroom above the marble in a tunnel
export const TUNNEL_ROOF = 2;   // mm of solid between tunnel ceiling and deck groove

export function bridgeRise(marbleD, levelMM) {
  return Math.max(1, Math.ceil((marbleD + TUNNEL_CLEAR + TUNNEL_ROOF) / levelMM - 1e-9));
}

// level of the path surface where opening d meets the neighbouring tile
export function edgeLevel(cell, d, rise) {
  const t = TILE_TYPES[cell.type];
  const lv = cell.level || 0;
  if (t.ramp) return d === cell.rot ? lv + 1 : lv;
  if (t.bridge) return d % 2 === cell.rot % 2 ? lv : lv + rise;
  return lv;
}

// level of the tile's top surface along side d (ramp sides slope: midpoint)
export function sideTop(cell, d, rise) {
  const t = TILE_TYPES[cell.type];
  const lv = cell.level || 0;
  if (t.bridge || t.tunnel) return lv + rise;
  if (t.ramp) return d === cell.rot ? lv + 1 : d === (cell.rot + 2) % 4 ? lv : lv + 0.5;
  return lv;
}

export function connsOf(type, rot) {
  const base = TILE_TYPES[type].conns;
  return [0, 1, 2, 3].map((d) => base[(d - rot + 4) % 4]);
}

export function rotForConns(type, wanted) {
  for (let r = 0; r < 4; r++) {
    const c = connsOf(type, r);
    if (c.every((open, d) => open === wanted.has(d))) return r;
  }
  return 0;
}

function distSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

// smooth (filleted) union of two fields — rounds the concave corner where
// two channel pieces meet, with blend radius k
function smin(a, b, k) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

// Build q(x,y) for a tile in local coords (origin at tile center, x∈[-s,s]).
// geom: { s: half cell, wHalf: half channel width, dishR: chamber dish radius }
export function makeTileQ(type, rot, geom) {
  const { s, wHalf, dishR } = geom;
  const w = s - wHalf; // shoulder width = corner fillet radius
  const conns = connsOf(type, rot);
  const open = [0, 1, 2, 3].filter((d) => conns[d]);

  if (TILE_TYPES[type].solid || TILE_TYPES[type].tunnel) {
    // filler: plain solid block; tunnel: solid roof (its path runs underneath)
    return () => s;
  }
  // ramp surface channel is a straight strip; the bridge roof carries a
  // straight strip across the tunnel axis
  if (TILE_TYPES[type].ramp) return makeTileQ('straight', rot % 2, geom);
  if (TILE_TYPES[type].bridge) return makeTileQ('straight', (rot + 1) % 2, geom);

  if (type === 'straight') {
    // distance to the center axis line
    const [ax, ay] = DIRS[open[0]];
    return (x, y) => Math.abs(x * ay - y * ax) - wHalf;
  }

  if (type === 'curve') {
    // quarter-arc strip centered on the corner between the two open edges
    let [d1, d2] = open;
    if ((d1 + 1) % 4 !== d2) [d1, d2] = [d2, d1];
    const cx = (DIRS[d1][0] + DIRS[d2][0]) * s;
    const cy = (DIRS[d1][1] + DIRS[d2][1]) * s;
    return (x, y) => Math.abs(Math.hypot(x - cx, y - cy) - s) - wHalf;
  }

  if (TILE_TYPES[type].chamber || TILE_TYPES[type].stub) {
    // dish (chamber only) ∪ a neck strip to each open edge; a stub with no dish
    // is a capsule that dead-ends in a rounded cap at the tile center.
    // Pieces are joined with a smooth union so the neck fillets into the dish
    // instead of meeting it at a sharp corner. The blend radius is small enough
    // that q is untouched at tile edges, keeping seams congruent.
    const dish = !!TILE_TYPES[type].chamber;
    const necks = open.map((d) => [DIRS[d][0] * s, DIRS[d][1] * s]);
    const k = s * 0.22;
    return (x, y) => {
      let q = dish ? Math.hypot(x, y) - dishR : Infinity;
      for (const [ex, ey] of necks) {
        const qn = distSeg(x, y, 0, 0, ex, ey) - wHalf;
        q = q === Infinity ? qn : smin(q, qn, k);
      }
      return q;
    };
  }

  // tee / cross: open plaza. Solid = strips on closed sides + quarter-circle
  // fillets at corners where two open edges meet.
  const strips = [];  // unit outward vector of each closed side
  const corners = []; // corner points between adjacent open sides
  for (let d = 0; d < 4; d++) {
    if (!conns[d]) strips.push(DIRS[d]);
    const e = (d + 1) % 4;
    if (conns[d] && conns[e]) {
      corners.push([(DIRS[d][0] + DIRS[e][0]) * s, (DIRS[d][1] + DIRS[e][1]) * s]);
    }
  }
  return (x, y) => {
    let q = -Infinity;
    for (const [sx, sy] of strips) q = Math.max(q, x * sx + y * sy - wHalf);
    for (const [cx, cy] of corners) q = Math.max(q, w - Math.hypot(x - cx, y - cy));
    return q;
  };
}

// ── colour theme ─────────────────────────────────────────────────────────
// THEME holds the active body/groove/trap colours (rgb arrays). It feeds the
// 2D sprites here and (via main.js) the 3D materials and 3MF export, so the
// whole studio recolours from one source. Colours come from the Bambu Lab
// filament library (see filaments.js); default is the teal scheme.
const mixC = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const rgbStr = (a) => `rgb(${a[0]}, ${a[1]}, ${a[2]})`;

const spriteCache = new Map();
const SPRITE_RES = 2; // supersample factor

export const THEME = {
  base: [0, 177, 183],      // Bambu Turquoise
  channel: [247, 230, 222], // Bambu Beige
  trap: [193, 46, 31],      // Bambu Red
  labelBase: 'rgb(0, 124, 128)',
  labelTrap: 'rgb(158, 38, 25)',
};

export function setTileTheme(p) {
  THEME.base = p.base;
  THEME.channel = p.channel;
  THEME.trap = p.trap;
  // labels sit on the groove fill — darken towards ink so they stay readable
  const lum = (THEME.base[0] * 0.299 + THEME.base[1] * 0.587 + THEME.base[2] * 0.114) / 255;
  THEME.labelBase = rgbStr(mixC(THEME.base, [20, 30, 26], lum > 0.75 ? 0.55 : 0.30));
  THEME.labelTrap = rgbStr(mixC(THEME.trap, [0, 0, 0], 0.18));
  spriteCache.clear(); // sprites are colour-baked, so drop cached ones
}

function tileSprite(type, rot, sizePx) {
  const key = `${type}|${rot}|${sizePx}`;
  const hit = spriteCache.get(key);
  if (hit) return hit;

  const n = Math.round(sizePx * SPRITE_RES);
  const cv = document.createElement('canvas');
  cv.width = n;
  cv.height = n;
  const cctx = cv.getContext('2d');
  const img = cctx.createImageData(n, n);

  const s = sizePx / 2;
  const geom = {
    s,
    wHalf: sizePx * CHANNEL_RATIO / 2,
    dishR: sizePx * CHAMBER_RATIO / 2,
  };
  const tt = TILE_TYPES[type];
  const qf = makeTileQ(type, rot, geom);
  // hidden path running under a bridge / tunnel roof
  const qUnder = tt.bridge || tt.tunnel ? makeTileQ('straight', rot % 2, geom) : null;
  const base = tt.trap ? THEME.trap : THEME.base;
  const chan = THEME.channel;
  const shadow = mixC(base, [16, 24, 20], 0.34);
  const [ux, uy] = DIRS[rot];
  const aa = 1.4 / SPRITE_RES; // anti-alias band in px-units
  const cover = (q) => { const t = 0.5 - q / (2 * aa); return t < 0 ? 0 : t > 1 ? 1 : t; };

  let p = 0;
  for (let j = 0; j < n; j++) {
    const y = ((j + 0.5) / n) * sizePx - s;
    for (let i = 0; i < n; i++) {
      const x = ((i + 0.5) / n) * sizePx - s;
      const t = cover(qf(x, y)); // 1 → channel, 0 → base
      let r = base[0] + (chan[0] - base[0]) * t;
      let g = base[1] + (chan[1] - base[1]) * t;
      let b = base[2] + (chan[2] - base[2]) * t;
      if (qUnder) {
        const u = cover(qUnder(x, y)) * (1 - t);
        r += (shadow[0] - r) * u; g += (shadow[1] - g) * u; b += (shadow[2] - b) * u;
      }
      if (tt.ramp) {
        // darker at the low end, full brightness at the top of the climb
        const k = 0.8 + 0.2 * ((x * ux + y * uy) / sizePx + 0.5);
        r *= k; g *= k; b *= k;
      }
      img.data[p++] = r;
      img.data[p++] = g;
      img.data[p++] = b;
      img.data[p++] = 255;
    }
  }
  cctx.putImageData(img, 0, 0);

  // vector marks in sprite pixels, rotated so local "up" is the tile's rot
  cctx.save();
  cctx.translate(n / 2, n / 2);
  cctx.rotate((rot * Math.PI) / 2);
  cctx.lineCap = 'round';
  cctx.lineJoin = 'round';
  if (tt.ramp) {
    // uphill chevrons
    cctx.strokeStyle = rgbStr(mixC(chan, [20, 30, 26], 0.45));
    cctx.lineWidth = n * 0.05;
    for (const off of [n * 0.13, -n * 0.1]) {
      cctx.beginPath();
      cctx.moveTo(-n * 0.12, off + n * 0.06);
      cctx.lineTo(0, off - n * 0.06);
      cctx.lineTo(n * 0.12, off + n * 0.06);
      cctx.stroke();
    }
  } else if (qUnder) {
    // dashed centre line marks the hidden tunnel path
    cctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
    cctx.lineWidth = n * 0.035;
    cctx.setLineDash([n * 0.07, n * 0.07]);
    // a bridge's own channel crosses on top, so the dashes stop at its banks
    const gap = tt.bridge ? n * (CHANNEL_RATIO / 2 + 0.03) : 0;
    cctx.beginPath();
    cctx.moveTo(0, -n / 2);
    cctx.lineTo(0, -gap);
    cctx.moveTo(0, gap);
    cctx.lineTo(0, n / 2);
    cctx.stroke();
  }
  cctx.restore();

  spriteCache.set(key, cv);
  return cv;
}

// Draw a tile onto a 2D canvas context. (x, y) is the top-left, size in px.
export function drawTile(ctx, type, rot, x, y, size, opts = {}) {
  ctx.save();
  if (opts.alpha != null) ctx.globalAlpha = opts.alpha;
  ctx.drawImage(tileSprite(type, rot, size), x, y, size, size);

  if (opts.label) {
    ctx.fillStyle = TILE_TYPES[type].trap ? THEME.labelTrap : THEME.labelBase;
    ctx.font = `700 ${Math.round(size * 0.24)}px Gabarito, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(opts.label, x + size / 2, y + size / 2 + size * 0.01);
  }
  ctx.restore();
}
