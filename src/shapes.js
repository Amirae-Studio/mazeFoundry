// Board outlines for shaped labyrinths (Pro): presets + outlines read from an
// uploaded SVG. Every outline is a closed polygon normalised to the box
// [-1, 1] × [-1, 1] (x right, z down, like the 2D plan), so the labyrinth can
// stretch it to any columns × rows.

const TAU = Math.PI * 2;

function normalise(pts) {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const [x, z] of pts) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  const w = x1 - x0 || 1, d = z1 - z0 || 1;
  return pts.map(([x, z]) => [+(((x - x0) / w) * 2 - 1).toFixed(4), +(((z - z0) / d) * 2 - 1).toFixed(4)]);
}

const heart = () => {
  const pts = [];
  for (let i = 0; i < 160; i++) {
    const t = (i / 160) * TAU;
    pts.push([16 * Math.sin(t) ** 3, -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))]);
  }
  return normalise(pts);
};

const ngon = (n, rot = 0) =>
  normalise(Array.from({ length: n }, (_, i) => [Math.cos(rot + (i / n) * TAU), Math.sin(rot + (i / n) * TAU)]));

// plump five-point star: thin tips can't hold a corridor, so keep it chubby
const star = () =>
  normalise(Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 ? 0.58 : 1;
    const a = -Math.PI / 2 + (i / 10) * TAU;
    return [r * Math.cos(a), r * Math.sin(a)];
  }));

const shield = () => {
  const pts = [[-1, -1], [1, -1], [1, 0.05]];
  // right flank curving down to the point, then mirrored back up
  for (let i = 1; i <= 24; i++) {
    const t = i / 24;
    pts.push([Math.cos((t * Math.PI) / 2) ** 0.8, 0.05 + 0.95 * Math.sin((t * Math.PI) / 2)]);
  }
  for (let i = 23; i >= 0; i--) {
    const t = i / 24;
    pts.push([-(Math.cos((t * Math.PI) / 2) ** 0.8), 0.05 + 0.95 * Math.sin((t * Math.PI) / 2)]);
  }
  return normalise(pts);
};

export const SHAPE_PRESETS = {
  heart: heart(),
  hexagon: ngon(6),
  star: star(),
  shield: shield(),
};

export const PRO_SHAPES = ['heart', 'hexagon', 'star', 'shield', 'custom'];

const area = (pts) => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x0, z0] = pts[i], [x1, z1] = pts[(i + 1) % pts.length];
    a += x0 * z1 - x1 * z0;
  }
  return a / 2;
};

// ── SVG upload ──
// Reads the largest closed outline out of an SVG file's text. The uploaded
// markup is only ever *parsed*: geometry attributes are copied onto fresh
// elements, so nothing from the file (scripts, styles, links) is inserted
// into the page.
const GEOMETRY = {
  path: ['d'],
  polygon: ['points'],
  polyline: ['points'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
};

export function outlineFromSVG(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.querySelector('parsererror')) throw new Error('That file is not a valid SVG.');
  const sources = [...doc.querySelectorAll(Object.keys(GEOMETRY).join(','))].slice(0, 200);
  if (!sources.length) throw new Error('No shapes found in that SVG (text and images are ignored).');

  const NS = 'http://www.w3.org/2000/svg';
  const host = document.createElementNS(NS, 'svg');
  host.setAttribute('width', '0');
  host.setAttribute('height', '0');
  host.style.position = 'absolute';
  document.body.appendChild(host);

  let best = null, bestArea = 0;
  try {
    for (const src of sources) {
      const tag = src.tagName.toLowerCase();
      const el = document.createElementNS(NS, tag);
      for (const name of GEOMETRY[tag]) {
        const v = src.getAttribute(name);
        if (v != null) el.setAttribute(name, v.slice(0, 200000));
      }
      host.appendChild(el);
      let len = 0;
      try { len = el.getTotalLength(); } catch { len = 0; }
      if (!(len > 0)) continue;

      // sample along the outline; a jump between samples means a new sub-path
      const N = 720;
      const step = len / N;
      let run = [];
      const runs = [run];
      let prev = null;
      for (let i = 0; i < N; i++) {
        const p = el.getPointAtLength(i * step);
        if (prev && Math.hypot(p.x - prev.x, p.y - prev.y) > step * 4) {
          run = [];
          runs.push(run);
        }
        run.push([p.x, p.y]);
        prev = p;
      }
      for (const r of runs) {
        if (r.length < 8) continue;
        const a = Math.abs(area(r));
        if (a > bestArea) { bestArea = a; best = r; }
      }
    }
  } finally {
    host.remove();
  }
  if (!best) throw new Error('Could not find a closed outline in that SVG.');

  // thin to ≤ 240 points so the saved design stays small
  const keep = Math.max(1, Math.ceil(best.length / 240));
  return normalise(best.filter((_, i) => i % keep === 0));
}
