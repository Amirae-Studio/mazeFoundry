import { TILE_TYPES, TILE_ORDER, drawTile, rotForConns, setTileTheme } from './tiles.js';
import { FILAMENT_LINES, findFilament, hexToRgb, hexToNum } from './filaments.js';
import { computeHandles } from './handles.js';
import { Editor } from './editor.js';
import { buildMazeMesh } from './mesh.js';
import { Viewer } from './viewer.js';
import { export3MF } from './export3mf.js';
import { drawXSection } from './xsection.js';

const $ = (id) => document.getElementById(id);

// ── editor ──
const editor = new Editor($('editorCanvas'), { onChange: onEditorChange });

// ── palette ──
const DIR_NAME = { N: 0, E: 1, S: 2, W: 3 };
const paletteEl = $('palette');
const paletteButtons = new Map();

// preview rotations chosen to read well at a glance
const PREVIEW_ROT = { start: 1, straight: 1, curve: 1, tee: 1, cross: 0, basin: 1, roundabout: 0, deadend: 1, trap: 1, filler: 0 };

const previewCtxs = []; // [{ ctx, type }] so thumbnails can be recoloured

for (const type of TILE_ORDER) {
  const t = TILE_TYPES[type];
  const btn = document.createElement('button');
  btn.className = 'piece-btn';
  btn.innerHTML = `<span class="piece-key">${t.key}</span><canvas width="116" height="116"></canvas><span class="piece-name">${t.name}</span>`;
  const cv = btn.querySelector('canvas');
  const cctx = cv.getContext('2d');
  cctx.scale(2, 2);
  drawTile(cctx, type, PREVIEW_ROT[type], 0, 0, 58);
  previewCtxs.push({ ctx: cctx, type });
  btn.addEventListener('click', () => selectPiece(type));
  paletteEl.appendChild(btn);
  paletteButtons.set(type, btn);
}

function redrawPreviews() {
  for (const { ctx, type } of previewCtxs) {
    ctx.clearRect(0, 0, 58, 58);
    drawTile(ctx, type, PREVIEW_ROT[type], 0, 0, 58);
  }
}

// eraser
{
  const btn = document.createElement('button');
  btn.className = 'piece-btn is-eraser';
  btn.innerHTML = `<span class="piece-key">E</span><canvas width="116" height="116"></canvas><span class="piece-name">Eraser</span>`;
  const cctx = btn.querySelector('canvas').getContext('2d');
  cctx.scale(2, 2);
  cctx.fillStyle = '#f1eee6';
  cctx.fillRect(0, 0, 58, 58);
  cctx.strokeStyle = '#e8502f';
  cctx.lineWidth = 3;
  cctx.setLineDash([5, 4]);
  cctx.strokeRect(6, 6, 46, 46);
  cctx.setLineDash([]);
  cctx.beginPath();
  cctx.moveTo(18, 18); cctx.lineTo(40, 40);
  cctx.moveTo(40, 18); cctx.lineTo(18, 40);
  cctx.stroke();
  btn.addEventListener('click', () => selectPiece('eraser'));
  paletteEl.appendChild(btn);
  paletteButtons.set('eraser', btn);
}

function selectPiece(type) {
  editor.selected = type;
  for (const [k, b] of paletteButtons) b.classList.toggle('selected', k === type);
  editor.render();
}
selectPiece('straight');

// ── keyboard ──
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  if (k === 'r') { editor.rotateSelection(); return; }
  if (k === 'e') { selectPiece('eraser'); return; }
  for (const type of TILE_ORDER) {
    if (TILE_TYPES[type].key === k) { selectPiece(type); return; }
  }
});

// ── settings ──
const inputs = {
  cols: $('colsInput'), rows: $('rowsInput'), cell: $('cellInput'),
  marble: $('marbleInput'), depth: $('depthInput'), base: $('baseInput'),
};

let handleMode = 'none';
const handleSeg = $('handleSeg');

handleSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (!b) return;
  setHandleMode(b.dataset.mode);
  onEditorChange();
});

function setHandleMode(mode) {
  handleMode = mode;
  for (const b of handleSeg.children) b.classList.toggle('on', b.dataset.mode === mode);
  editor.setHandleMode(mode);
}

let roundEdges = false;
const edgeSeg = $('edgeSeg');

edgeSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-edge]');
  if (!b) return;
  setRoundEdges(b.dataset.edge === 'round');
  save();
});

function setRoundEdges(on) {
  roundEdges = on;
  for (const b of edgeSeg.children) b.classList.toggle('on', (b.dataset.edge === 'round') === on);
  editor.setRoundEdges(on);
}

function readParams() {
  return {
    cellMM: +inputs.cell.value || 32,
    marbleD: +inputs.marble.value || 12,
    grooveDepth: +inputs.depth.value || 7.5,
    baseH: +inputs.base.value || 14,
    handleMode,
    roundEdges,
  };
}

function refreshReadout() {
  const p = readParams();
  $('boardDims').textContent = `${editor.cols * p.cellMM} × ${editor.rows * p.cellMM} mm`;
  editor.setCellMM(p.cellMM);
  refreshXSection();
}

inputs.cols.addEventListener('change', () => editor.setGrid(clampInt(inputs.cols, 2, 12), editor.rows));
inputs.rows.addEventListener('change', () => editor.setGrid(editor.cols, clampInt(inputs.rows, 2, 12)));
for (const key of ['cell', 'marble', 'depth', 'base']) {
  inputs[key].addEventListener('change', () => { refreshReadout(); save(); });
}

function clampInt(input, lo, hi) {
  const v = Math.max(lo, Math.min(hi, Math.round(+input.value || lo)));
  input.value = v;
  return v;
}

// ── generate / viewer ──
const viewer = new Viewer($('viewerCanvas'));
const generateBtn = $('generateBtn');
const genNote = $('genNote');
const issuesBadge = $('issuesBadge');

function onEditorChange() {
  const count = editor.cells.size;
  const issues = editor.mismatches().length;
  generateBtn.disabled = count === 0;
  let note = count === 0
    ? 'Place at least one piece to generate.'
    : issues > 0
      ? `${count} pieces · ${issues} blocked opening${issues > 1 ? 's' : ''} (red ticks)`
      : `${count} pieces · all openings match`;
  if (count > 0 && handleMode !== 'none') {
    const got = computeHandles(editor.cells, handleMode, +inputs.cell.value || 32).length;
    const want = handleMode === 'grips' ? 2 : 1;
    if (got < want) note += ` · ${want - got === 2 ? 'grips need' : 'handle needs'} a closed outer wall`;
  }
  genNote.textContent = note;
  issuesBadge.hidden = issues === 0;
  issuesBadge.textContent = `⚠ ${issues} blocked opening${issues > 1 ? 's' : ''}`;
  inputs.cols.value = editor.cols;
  inputs.rows.value = editor.rows;
  refreshReadout();
  save();
}

generateBtn.addEventListener('click', () => {
  const params = readParams();
  const { geometry, marble, handles } = buildMazeMesh(editor.cells, params);
  viewer.show(geometry, marble, params);
  $('editorView').hidden = true;
  $('viewerView').hidden = false;
  const tris = (geometry.index ? geometry.index.count : geometry.attributes.position.count) / 3;
  const handleNote = handles ? ` · ${handleMode === 'grips' ? `${handles} side grip${handles > 1 ? 's' : ''}` : 'paddle handle'}` : '';
  $('viewerInfo').textContent =
    `${editor.cols * params.cellMM} × ${editor.rows * params.cellMM} mm board · marble Ø ${params.marbleD} mm${handleNote} · ${tris.toLocaleString()} triangles · drag to orbit`;
  viewer.fit();
});

$('backBtn').addEventListener('click', () => {
  viewer.stop();
  $('viewerView').hidden = true;
  $('editorView').hidden = false;
});

$('exportBtn').addEventListener('click', () => viewer.exportSTL('maze-foundry.stl'));

$('export3mfBtn').addEventListener('click', () => {
  if (!viewer.mazeMesh) return;
  const mats = [{ name: `${bodyFil.name} (Bambu ${bodyFil.line})`, hex: bodyFil.hex }];
  if (colorMode === 'double') {
    mats.push({ name: `${grooveFil.name} (Bambu ${grooveFil.line})`, hex: grooveFil.hex });
  }
  const blob = export3MF(viewer.mazeMesh.geometry, mats);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'maze-foundry.3mf';
  a.click();
  URL.revokeObjectURL(a.href);
});

// ── appearance: two Bambu-filament colour slots ──
const PAPER = [241, 238, 230];
const INK = [31, 58, 46];
const TRAP_RGB = hexToRgb('#C12E1F'); // Bambu Red — fixed trap marker in 2D
const mixC = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const cssRgb = (a) => `rgb(${a[0]}, ${a[1]}, ${a[2]})`;
const lumOf = (a) => (a[0] * 0.299 + a[1] * 0.587 + a[2] * 0.114) / 255;

let bodyFil = findFilament('Turquoise'); // default: teal scheme
let grooveFil = findFilament('Beige');
let colorMode = 'double'; // 'single' → one filament; grooves keep a neutral tone in 2D
const DEFAULT_GROOVE = findFilament('Beige');

const colorModeSeg = $('colorModeSeg');
colorModeSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-cmode]');
  if (!b) return;
  setColorMode(b.dataset.cmode);
  applyColors();
});

function setColorMode(mode) {
  colorMode = mode;
  for (const b of colorModeSeg.children) b.classList.toggle('on', b.dataset.cmode === mode);
  $('slotGroove').hidden = mode === 'single';
  $('roleBody').textContent = mode === 'single' ? 'Colour' : 'Top / body';
}

function applyColors() {
  const bodyRgb = hexToRgb(bodyFil.hex);
  // single-colour prints keep neutral grooves in the flat 2D views so the
  // channels stay readable; the 3D preview shows the true one-colour part
  const grooveEff = colorMode === 'single' ? DEFAULT_GROOVE : grooveFil;
  const grooveRgb = hexToRgb(grooveEff.hex);

  setTileTheme({ base: bodyRgb, channel: grooveRgb, trap: TRAP_RGB });
  editor.render();
  redrawPreviews();
  viewer.setColors(
    hexToNum(bodyFil.hex),
    colorMode === 'single' ? hexToNum(bodyFil.hex) : hexToNum(grooveFil.hex)
  );

  // UI chrome follows the body colour; guard against very light/white picks
  const lum = lumOf(bodyRgb);
  const chrome = lum > 0.72 ? mixC(bodyRgb, INK, 0.55) : bodyRgb;
  const root = document.documentElement.style;
  root.setProperty('--mint', cssRgb(chrome));
  root.setProperty('--mint-deep', cssRgb(mixC(chrome, [0, 0, 0], 0.2)));
  root.setProperty('--mint-tint', cssRgb(mixC(chrome, PAPER, 0.8)));

  // slot buttons
  $('chipBody').style.setProperty('--chip', bodyFil.hex);
  $('chipGroove').style.setProperty('--chip', grooveFil.hex);
  $('nameBody').textContent = bodyFil.name;
  $('nameGroove').textContent = grooveFil.name;

  refreshXSection();
  save();
}

// filament picker popover (shared by both slots)
const pop = document.createElement('div');
pop.className = 'fil-pop';
pop.hidden = true;
document.body.appendChild(pop);
let popSlot = null; // 'body' | 'groove'

function openPop(slot, anchor) {
  popSlot = slot;
  const current = slot === 'body' ? bodyFil : grooveFil;
  pop.innerHTML = `<div class="fil-pop-title">${slot === 'body' ? 'Top / body' : 'Groove'} colour</div>`;
  for (const { line, colors } of FILAMENT_LINES) {
    const label = document.createElement('div');
    label.className = 'fil-line';
    label.textContent = `Bambu ${line}`;
    pop.appendChild(label);
    const grid = document.createElement('div');
    grid.className = 'fil-grid';
    for (const [name, hex] of Object.entries(colors)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'fil-swatch' + (name === current.name ? ' selected' : '');
      b.style.background = hex;
      b.title = `${name} · ${hex}`;
      b.addEventListener('mouseenter', () => { cur.textContent = `${name} · ${hex}`; });
      b.addEventListener('click', () => {
        if (popSlot === 'body') bodyFil = findFilament(name);
        else grooveFil = findFilament(name);
        closePop();
        applyColors();
      });
      grid.appendChild(b);
    }
    pop.appendChild(grid);
  }
  const cur = document.createElement('div');
  cur.className = 'fil-pop-cur';
  cur.textContent = `${current.name} · ${current.hex}`;
  pop.addEventListener('mouseleave', () => { cur.textContent = `${current.name} · ${current.hex}`; });
  pop.appendChild(cur);

  const rect = anchor.getBoundingClientRect();
  pop.hidden = false;
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  pop.style.left = `${Math.max(10, Math.min(rect.left, window.innerWidth - pw - 10))}px`;
  pop.style.top = `${rect.bottom + 8 + ph > window.innerHeight ? rect.top - ph - 8 : rect.bottom + 8}px`;
}

function closePop() { pop.hidden = true; popSlot = null; }

$('slotBody').addEventListener('click', (e) => { e.stopPropagation(); popSlot === 'body' ? closePop() : openPop('body', e.currentTarget); });
$('slotGroove').addEventListener('click', (e) => { e.stopPropagation(); popSlot === 'groove' ? closePop() : openPop('groove', e.currentTarget); });
document.addEventListener('click', (e) => { if (!pop.hidden && !pop.contains(e.target)) closePop(); });
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePop(); });

// ── steppers (columns / rows) ──
for (const b of document.querySelectorAll('.step-btn')) {
  b.addEventListener('click', () => {
    const input = $(b.dataset.for);
    const v = Math.max(+input.min, Math.min(+input.max, (+input.value || +input.min) + +b.dataset.step));
    input.value = v;
    input.dispatchEvent(new Event('change'));
  });
}

// ── cross-section side view ──
function refreshXSection() {
  drawXSection($('xsectionCanvas'), readParams(), {
    body: hexToRgb(bodyFil.hex),
    groove: hexToRgb((colorMode === 'single' ? DEFAULT_GROOVE : grooveFil).hex),
  });
}

// ── reset everything ──
$('resetBtn').addEventListener('click', () => {
  if (!confirm('Reset Maze Foundry to its default state? This clears the board, colours and all settings.')) return;
  localStorage.removeItem('maze-foundry');
  location.reload();
});

// ── sample maze (echoes the reference sheet: start → junctions → trap → end) ──
const S = (dirs) => new Set(dirs.map((d) => DIR_NAME[d]));
const SAMPLE = [
  [0, 0, 'start', ['E']],
  [1, 0, 'straight', ['E', 'W']],
  [2, 0, 'basin', ['E', 'W']],
  [3, 0, 'curve', ['W', 'S']],
  [0, 1, 'filler', []],
  [0, 2, 'filler', []],
  [1, 1, 'curve', ['E', 'S']],
  [2, 1, 'tee', ['E', 'S', 'W']],
  [3, 1, 'roundabout', ['N', 'E', 'S', 'W']],
  [4, 1, 'curve', ['W', 'S']],
  [1, 2, 'straight', ['N', 'S']],
  [2, 2, 'deadend', ['N']],
  [3, 2, 'trap', ['N']],
  [4, 2, 'straight', ['N', 'S']],
  [0, 3, 'start', ['E']],
  [1, 3, 'tee', ['N', 'E', 'W']],
  [2, 3, 'straight', ['E', 'W']],
  [3, 3, 'straight', ['E', 'W']],
  [4, 3, 'curve', ['N', 'W']],
].map(([c, r, type, dirs]) => [c, r, type, rotForConns(type, S(dirs))]);

$('sampleBtn').addEventListener('click', () => editor.load(5, 4, SAMPLE));
$('clearBtn').addEventListener('click', () => editor.clear());

// ── persistence ──
function save() {
  const data = {
    cols: editor.cols,
    rows: editor.rows,
    tiles: [...editor.cells.entries()].map(([k, v]) => [...k.split(',').map(Number), v.type, v.rot]),
    params: readParams(),
    colors: { body: bodyFil.name, groove: grooveFil.name, mode: colorMode },
  };
  localStorage.setItem('maze-foundry', JSON.stringify(data));
}

function restore() {
  try {
    const data = JSON.parse(localStorage.getItem('maze-foundry'));
    if (!data) return false;
    inputs.cell.value = data.params.cellMM;
    inputs.marble.value = data.params.marbleD;
    inputs.depth.value = data.params.grooveDepth;
    inputs.base.value = data.params.baseH;
    if (data.colors) {
      bodyFil = findFilament(data.colors.body);
      grooveFil = findFilament(data.colors.groove);
      if (['single', 'double'].includes(data.colors.mode)) setColorMode(data.colors.mode);
    }
    if (['none', 'grips', 'paddle'].includes(data.params.handleMode)) {
      setHandleMode(data.params.handleMode);
    }
    if (typeof data.params.roundEdges === 'boolean') {
      setRoundEdges(data.params.roundEdges);
    }
    editor.load(data.cols, data.rows, data.tiles);
    return true;
  } catch {
    return false;
  }
}

// ── boot ──
if (!restore()) {
  editor.load(5, 4, SAMPLE);
}
applyColors();
