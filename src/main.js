import { TILE_TYPES, TILE_ORDER, drawTile, rotForConns, setTileTheme, bridgeRise } from './tiles.js';
import { FILAMENT_LINES, findFilament, hexToRgb, hexToNum } from './filaments.js';
import { computeHandles } from './handles.js';
import { Editor } from './editor.js';
import { buildMazeMesh } from './mesh.js';
import { LAB_DEFAULTS, normalizeLab, buildLabyrinth, buildLabyrinthMesh, drawLabyrinth } from './labyrinth.js';
import { Viewer } from './viewer.js';
import { export3MF } from './export3mf.js';
import { toSTL, toOBJ, downloadBlob, ballGeometry, ballBeside } from './exporters.js';
import { drawXSection } from './xsection.js';
import { auth } from './auth.js';
import { isConfigured } from './supabase.js';
import { initLibrary, openLibrary } from './library.js';
import { refreshIcons } from './icons.js';
import { IN_MAKERLAB } from './env.js';
import { initMakerLab, exportArtifacts, confirmAction, toast, ensureAccess, isUnlocked } from './makerlab.js';
import { PRO_SHAPES, outlineFromSVG } from './shapes.js';
import { engraveBase, engraveFrame, engraveSpot, engravePick, cleanEngraveText, normalizeEngrave, ENGRAVE_DEFAULTS } from './engrave.js';
import engraveFont from 'three/examples/fonts/helvetiker_bold.typeface.json';

const $ = (id) => document.getElementById(id);

const STORAGE_KEY = 'maze-foundry';
const storage = {
  get() { try { return localStorage.getItem(STORAGE_KEY); } catch { return null; } },
  set(v) { try { localStorage.setItem(STORAGE_KEY, v); } catch { /* storage unavailable */ } },
  remove() { try { localStorage.removeItem(STORAGE_KEY); } catch { /* storage unavailable */ } },
};

// Inside MakerLab the host owns accounts, exports and payments: hide the
// Supabase account / cloud library chrome and connect to the host early.
document.body.classList.toggle('in-makerlab', IN_MAKERLAB);
// Pro state is display-only and always read back from the SDK (handshake
// snapshot + onPaymentChange); the real gate is ensureAccess() on Generate.
function refreshPro() {
  const on = IN_MAKERLAB && isUnlocked();
  document.body.classList.toggle('pro-unlocked', on);
  const btn = document.getElementById('proBtn');
  if (!btn) return;
  btn.hidden = !IN_MAKERLAB;
  document.getElementById('proBtnLabel').textContent = on ? 'Pro unlocked' : 'Get Pro';
  btn.title = on ? 'Tile builder, custom shapes and engraving are unlocked' : 'Unlock Tile builder, custom shapes and text engraving';
}
initMakerLab({ onPaymentChange: refreshPro }).then(refreshPro);

// ── editor ──
const editor = new Editor($('editorCanvas'), { onChange: onEditorChange });

// ── palette ──
const DIR_NAME = { N: 0, E: 1, S: 2, W: 3 };
const paletteEl = $('palette');
const paletteButtons = new Map();

// preview rotations chosen to read well at a glance
const PREVIEW_ROT = { start: 1, straight: 1, curve: 1, tee: 1, cross: 0, ramp: 1, bridge: 0, tunnel: 1, basin: 1, roundabout: 0, deadend: 1, trap: 1, filler: 0 };

const previewCtxs = []; // [{ ctx, type }] so thumbnails can be recoloured

for (const type of TILE_ORDER) {
  const t = TILE_TYPES[type];
  const btn = document.createElement('button');
  btn.className = 'piece-btn';
  btn.innerHTML = `<span class="piece-key">${t.key.toUpperCase()}</span><canvas width="116" height="116"></canvas><span class="piece-name">${t.name}</span>`;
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
  if (e.target.tagName === 'INPUT' || mode === 'lab') return;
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
  level: $('levelInput'),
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
  $('shapeField').hidden = mode !== 'custom';
  editor.setHandleMode(mode);
}

const shapeSeg = $('shapeSeg');
shapeSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-shape]');
  if (!b) return;
  editor.handleShape = b.dataset.shape;
  for (const s of shapeSeg.children) s.classList.toggle('on', s === b);
});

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
    levelMM: +inputs.level.value || 8,
    handleMode,
    customHandles: editor.customHandles.map((h) => ({ ...h })),
    roundEdges,
  };
}

function refreshReadout() {
  const p = readParams();
  const rise = bridgeRise(p.marbleD, p.levelMM);
  // tallest point: highest tile top (bridge / tunnel roofs, ramp high ends)
  let top = 0;
  for (const cell of editor.cells.values()) {
    const t = TILE_TYPES[cell.type];
    top = Math.max(top, (cell.level || 0) + (t.bridge || t.tunnel ? rise : t.ramp ? 1 : 0));
  }
  $('boardDims').textContent =
    `${editor.cols * p.cellMM} × ${editor.rows * p.cellMM} × ${+(p.baseH + top * p.levelMM).toFixed(1)} mm`;
  $('levelNote').textContent = `bridges & tunnels rise ${rise} levels`;
  editor.setRise(rise);
  editor.setCellMM(p.cellMM);
  refreshXSection();
}

inputs.cols.addEventListener('change', () => editor.setGrid(clampInt(inputs.cols, 2, 12), editor.rows));
inputs.rows.addEventListener('change', () => editor.setGrid(editor.cols, clampInt(inputs.rows, 2, 12)));
for (const key of ['cell', 'marble', 'depth', 'base', 'level']) {
  inputs[key].addEventListener('change', onEditorChange);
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
  refreshReadout(); // first: sets the bridge rise the level checks use
  const count = editor.cells.size;
  const issues = editor.mismatches().length;
  generateBtn.disabled = count === 0;
  let note = count === 0
    ? 'Place at least one piece to generate.'
    : issues > 0
      ? `${count} pieces · ${issues} blocked opening${issues > 1 ? 's' : ''} (red ticks)`
      : `${count} pieces · all openings match`;
  if (count > 0 && handleMode === 'custom') {
    const n = editor.customHandles.length;
    note += n ? ` · ${n} handle${n > 1 ? 's' : ''}` : ' · click a ⊕ marker to add a handle';
  } else if (count > 0 && handleMode !== 'none') {
    const got = computeHandles(editor.cells, handleMode, +inputs.cell.value || 32).length;
    const want = handleMode === 'grips' ? 2 : 1;
    if (got < want) note += ` · ${want - got === 2 ? 'grips need' : 'handle needs'} a closed outer wall`;
  }
  genNote.textContent = note;
  issuesBadge.hidden = issues === 0;
  issuesBadge.textContent = `⚠ ${issues} blocked opening${issues > 1 ? 's' : ''}`;
  inputs.cols.value = editor.cols;
  inputs.rows.value = editor.rows;
  if (mode === 'lab') updateLabNote();
  save();
}

// ── stage view switching (editor / 3D viewer) ──
function showView(name) {
  $('editorView').hidden = name !== 'editor';
  $('viewerView').hidden = name !== 'viewer';
  if (name !== 'viewer') viewer.stop();
}

// ── page routing (#/ studio · #/community · #/mine) ──
function route() {
  const h = location.hash;
  // Community needs Supabase sign-in, which can't run in MakerLab; My mazes
  // works there from this browser's storage
  const mode = h.startsWith('#/mine') ? 'mine'
    : h.startsWith('#/community') && !IN_MAKERLAB ? 'community' : null;
  $('studioPage').hidden = !!mode;
  $('libraryPage').hidden = !mode;
  for (const a of document.querySelectorAll('.nav-link')) {
    a.classList.toggle('active', a.dataset.page === (mode || 'studio'));
  }
  if (mode) {
    showView('editor'); // park the stage so the 3D loop isn't running off-screen
    openLibrary(mode);
  }
}
window.addEventListener('hashchange', route);

// ── Pro ──
// Tile builder, shaped boards and engraving are the paid function point in
// MakerLab. Designing and previewing stay free; the host is asked for access
// each time a Pro design is turned into a mesh or exported.
let engraveText = '';
// Optional printed ball (free): exported on its own plate, in its own colour.
const BALL_COLORS = [
  ['Silver', '#c9ced6'], ['White', '#ffffff'], ['Black', '#1f1f22'], ['Red', '#d6342c'],
  ['Orange', '#f28c28'], ['Yellow', '#f5c518'], ['Green', '#2e9e5b'], ['Blue', '#2b6fd6'],
];
let ball = { include: false, color: BALL_COLORS[0][1] };
const normalizeBall = (b) => ({
  include: b?.include === true,
  color: BALL_COLORS.some(([, hex]) => hex === b?.color) ? b.color : BALL_COLORS[0][1],
});
const ballName = () => BALL_COLORS.find(([, hex]) => hex === ball.color)?.[0] ?? 'Ball';
const ballDiameter = () => (mode === 'lab' ? lab.marbleD : readParams().marbleD);
let engraveOpts = normalizeEngrave(); // { size mm, depth mm, accent }
let viewerIsPro = false;
function proNeeds() {
  const needs = [];
  if (mode !== 'lab') needs.push('Tile builder');
  else if (PRO_SHAPES.includes(lab.shape)) needs.push('Custom shapes');
  if (engraveText.trim()) needs.push('Text engraving');
  return needs;
}
async function proAllowed() {
  if (!IN_MAKERLAB || !proNeeds().length) return true;
  return ensureAccess(undefined, { reason: proNeeds().join(', ') });
}
// minSolid: thinnest floor above the underside; sideSolid: solid behind a side face
function withEngraving(geometry, minSolid, sideSolid) {
  engraveFrameData = null;
  engraveLayout = null;
  if (!engraveText.trim()) return { geometry, note: '' };
  try {
    engraveFrameData = engraveFrame(geometry);
    const r = engraveBase(geometry, engraveText, engraveFont, { ...engraveOpts, minSolid, sideSolid, frame: engraveFrameData });
    engraveLayout = r.layout ?? null;
    return { geometry: r.geometry, note: r.note ? ` · ${r.note}` : '' };
  } catch (err) {
    console.error('[engrave]', err);
    return { geometry, note: ' · engraving skipped' };
  }
}

let generating = false;
generateBtn.addEventListener('click', async () => {
  if (generating) return;
  generating = true;
  try {
    if (!(await proAllowed())) return;
  } finally {
    generating = false;
  }
  viewerIsPro = proNeeds().length > 0;
  if (mode === 'lab') { generateLab(); return; }
  const params = readParams();
  const built = buildMazeMesh(editor.cells, params);
  const { marble, handles, stats } = built;
  const engraved = withEngraving(built.geometry, params.baseH - stats.g, Math.max(1.2, params.cellMM / 2 - stats.halfW));
  const geometry = engraved.geometry;
  const keepView = !$('viewerView').hidden; // re-cut in place: don't move the camera
  viewer.show(geometry, marble, keepView);
  showView('viewer');
  const tris = geometry.index.count / 3;
  const handleNote = handles
    ? ` · ${handleMode === 'grips' ? `${handles} side grip${handles > 1 ? 's' : ''}`
        : handleMode === 'custom' ? `${handles} custom handle${handles > 1 ? 's' : ''}`
        : 'paddle handle'}`
    : '';
  $('viewerInfo').textContent =
    `${editor.cols * params.cellMM} × ${editor.rows * params.cellMM} × ${stats.height.toFixed(1)} mm · marble Ø ${params.marbleD} mm${handleNote}${engraved.note} · ${tris.toLocaleString()} triangles · drag to orbit`;
  if (!keepView) viewer.fit();
});

$('backBtn').addEventListener('click', () => showView('editor'));

// Standalone site: downloads are gated behind sign-in + a MakerWorld access
// code. MakerLab: the host owns the export flow, quota and commercial
// license, so the app must not gate exports itself.
function gated(fn) {
  return () => {
    if (!IN_MAKERLAB && !auth.canDownload()) { openUnlockModal(); return; }
    fn();
  };
}

function exportMaterials() {
  const lab = mode === 'lab';
  const mats = [{ role: lab ? 'Walls' : 'Body', name: `${bodyFil.name} (Bambu ${bodyFil.line})`, hex: bodyFil.hex }];
  if (colorMode === 'double') {
    mats.push({ role: lab ? 'Floor' : 'Grooves', name: `${grooveFil.name} (Bambu ${grooveFil.line})`, hex: grooveFil.hex });
  }
  return mats;
}

const exportBaseName = () => (mode === 'lab' ? 'maze-foundry-labyrinth' : 'maze-foundry');
const ballMaterial = () => ({ role: 'Ball', name: ballName(), hex: ball.color });

let exporting = false;
async function exportViaMakerLab(format) {
  const geometry = viewer.exportGeometry;
  if (!geometry || exporting) return;
  exporting = true;
  for (const id of ['export3mfBtn', 'exportBtn']) $(id).disabled = true;
  try {
    // a Pro mesh is a paid run: the host re-checks access before it leaves
    if (viewerIsPro && !(await ensureAccess())) return;
    const base = exportBaseName();
    const common = {
      coverImage: viewer.capture(),
      description: $('viewerInfo').textContent.replace(/ · drag to orbit$/, '').slice(0, 1000),
    };
    const ballGeo = ball.include ? ballGeometry(ballDiameter()) : null;
    const artifacts = [];
    if (format === 'stl') {
      artifacts.push({ ...common, fileName: `${base}.stl`, format: 'stl', buffer: toSTL(geometry) });
      // STL has no plates: the ball goes along as a second file
      if (ballGeo) artifacts.push({ ...common, fileName: `${base}-ball.stl`, format: 'stl', buffer: toSTL(ballGeo) });
    } else {
      const { obj, mtl } = toOBJ(geometry, exportMaterials(), `${base}.mtl`);
      if (ballGeo) {
        // multi-plate OBJ: plate 1 = the maze, plate 2 = the ball (a sphere
        // only touches the bed at a point, so that plate prints with supports)
        const b = toOBJ(ballGeo, [ballMaterial()], `${base}.mtl`, 'ball');
        artifacts.push({
          ...common, fileName: `${base}.obj`, format: 'obj', buffer: [obj, b.obj], mtl: `${mtl}\n${b.mtl}`,
          printConfig: { plates: [{}, { enableSupport: '1' }] },
        });
      } else {
        artifacts.push({ ...common, fileName: `${base}.obj`, format: 'obj', buffer: obj, mtl });
      }
    }
    if (await exportArtifacts(artifacts)) await toast('Export ready — happy printing!', 'success');
  } catch (err) {
    console.error(err);
    await toast(`Export failed: ${err?.message ?? err}`, 'error');
  } finally {
    exporting = false;
    for (const id of ['export3mfBtn', 'exportBtn']) $(id).disabled = false;
  }
}

$('exportBtn').addEventListener('click', gated(() => {
  if (!viewer.exportGeometry) return;
  if (IN_MAKERLAB) { exportViaMakerLab('stl'); return; }
  // one file: the ball sits on the bed beside the board
  const solids = ball.include
    ? [viewer.exportGeometry, ballBeside(ballGeometry(ballDiameter()), viewer.exportGeometry)]
    : viewer.exportGeometry;
  downloadBlob(new Blob([toSTL(solids)], { type: 'model/stl' }), `${exportBaseName()}.stl`);
}));

$('export3mfBtn').addEventListener('click', gated(() => {
  if (!viewer.exportGeometry) return;
  if (IN_MAKERLAB) { exportViaMakerLab('3mf'); return; }
  // one file: the ball is a second object beside the board, in its own colour
  const extra = ball.include
    ? [{ geometry: ballBeside(ballGeometry(ballDiameter()), viewer.exportGeometry), material: ballMaterial(), name: 'ball' }]
    : [];
  downloadBlob(export3MF(viewer.exportGeometry, exportMaterials(), 'Maze Foundry board', extra), `${exportBaseName()}.3mf`);
}));

// ── account UI + unlock modal ──
const accountArea = $('accountArea');
const unlockModal = $('unlockModal');
const escHtml = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function renderAccount() {
  if (!isConfigured) {
    accountArea.innerHTML =
      '<span class="account-off mono" title="Add Supabase keys to .env.local — see SUPABASE_SETUP.md">cloud off</span>';
    return;
  }
  if (!auth.user) {
    accountArea.innerHTML = '<button type="button" class="btn btn-ghost btn-sm" id="signInBtn">Sign in with Google</button>';
    accountArea.querySelector('#signInBtn').addEventListener('click', () => auth.signIn());
    return;
  }
  const meta = auth.user.user_metadata || {};
  const name = meta.full_name || auth.user.email || 'signed in';
  accountArea.innerHTML = `
    ${meta.avatar_url ? `<img class="avatar" src="${escHtml(meta.avatar_url)}" alt="" referrerpolicy="no-referrer">` : ''}
    <span class="account-name" title="${escHtml(name)}">${escHtml(name)}</span>
    <span class="lock-badge ${auth.unlocked ? 'is-open' : ''}" id="lockBadge">${auth.unlocked ? '✓ unlocked' : '🔒 locked'}</span>
    <button type="button" class="btn btn-ghost btn-sm" id="signOutBtn">Sign out</button>`;
  accountArea.querySelector('#signOutBtn').addEventListener('click', () => auth.signOut());
  if (!auth.unlocked) accountArea.querySelector('#lockBadge').addEventListener('click', openUnlockModal);
}

function updateExportButtons() {
  const locked = !IN_MAKERLAB && !auth.canDownload();
  $('export3mfBtn').textContent = locked ? '🔒 Export 3MF' : '⤓ Export 3MF';
  $('exportBtn').textContent = locked ? '🔒 STL' : 'STL';
}

function refreshUnlockModal() {
  $('unlockConfig').hidden = isConfigured;
  $('unlockSignin').hidden = !isConfigured || !!auth.user;
  $('unlockRedeem').hidden = !isConfigured || !auth.user || auth.unlocked;
  $('unlockDone').hidden = !isConfigured || !auth.user || !auth.unlocked;
}

function openUnlockModal() {
  refreshUnlockModal();
  $('redeemErr').textContent = '';
  unlockModal.hidden = false;
  if (!$('unlockRedeem').hidden) $('accessCodeInput').focus();
}

$('unlockClose').addEventListener('click', () => { unlockModal.hidden = true; });
unlockModal.addEventListener('click', (e) => { if (e.target === unlockModal) unlockModal.hidden = true; });
$('modalSignInBtn').addEventListener('click', () => auth.signIn());

async function submitRedeem() {
  const btn = $('redeemBtn');
  btn.disabled = true;
  btn.textContent = '…';
  const result = await auth.redeem($('accessCodeInput').value);
  btn.disabled = false;
  btn.textContent = 'Unlock';
  $('redeemErr').textContent = result.ok ? '' : result.message;
  if (result.ok) refreshUnlockModal();
}

$('redeemBtn').addEventListener('click', submitRedeem);
$('accessCodeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitRedeem(); });

auth.onChange(() => {
  renderAccount();
  updateExportButtons();
  if (!unlockModal.hidden) refreshUnlockModal();
});
renderAccount();
updateExportButtons();
if (!IN_MAKERLAB) auth.init();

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

function setColorMode(cmode) {
  colorMode = cmode;
  for (const b of colorModeSeg.children) b.classList.toggle('on', b.dataset.cmode === cmode);
  $('slotGroove').hidden = cmode === 'single';
  refreshSlotRoles();
}

function refreshSlotRoles() {
  $('roleBody').textContent = colorMode === 'single' ? 'Colour' : mode === 'lab' ? 'Walls' : 'Top / body';
  $('roleGroove').textContent = mode === 'lab' ? 'Floor' : 'Grooves';
}

function applyColors() {
  const bodyRgb = hexToRgb(bodyFil.hex);
  // single-colour prints keep neutral grooves in the flat 2D views so the
  // channels stay readable; the 3D preview shows the true one-colour part
  const grooveEff = colorMode === 'single' ? DEFAULT_GROOVE : grooveFil;
  const grooveRgb = hexToRgb(grooveEff.hex);

  setTileTheme({ base: bodyRgb, channel: grooveRgb, trap: TRAP_RGB });
  syncEngraveControls(); // colour chips on the text-colour switch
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
  drawLabPreview();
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
  // property, not addEventListener: one handler per open, not one more each time
  pop.onmouseleave = () => { cur.textContent = `${current.name} · ${current.hex}`; };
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
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closePop();
    $('unlockModal').hidden = true;
    $('saveModal').hidden = true;
  }
});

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
$('resetBtn').addEventListener('click', async () => {
  const ok = await confirmAction({
    title: 'Reset to defaults?',
    content: 'Reset Maze Foundry to its default state? This clears the board, colours and all settings.',
    confirmText: 'Reset',
  });
  if (!ok) return;
  storage.remove();
  location.reload();
});

// ── sample maze: a multi-level showcase ──
// Start 1 (bottom left) climbs two ramps onto a bridge, crossing over the
// north–south path in its tunnel, then ramps down to the finish (start 2).
// Terraced fillers, a trap and a hidden tunnel to a dead end fill the rest.
// Entries: [col, row, type, openings | uphill dir | rot, level]
const S = (dirs) => new Set(dirs.map((d) => DIR_NAME[d]));
const SAMPLE = [
  [0, 4, 'start', ['N'], 0],
  [0, 0, 'curve', ['E', 'S'], 0],
  [1, 0, 'straight', ['E', 'W'], 0],
  [2, 0, 'straight', ['E', 'W'], 0],
  [3, 0, 'tee', ['E', 'S', 'W'], 0],
  [4, 0, 'straight', ['E', 'W'], 0],
  [5, 0, 'straight', ['E', 'W'], 0],
  [6, 0, 'curve', ['W', 'S'], 0],
  [0, 1, 'straight', ['N', 'S'], 0],
  [1, 1, 'filler', [], 1],
  [2, 1, 'filler', [], 2],
  [3, 1, 'straight', ['N', 'S'], 0],
  [4, 1, 'filler', [], 2],
  [5, 1, 'filler', [], 1],
  [6, 1, 'trap', ['N'], 0],
  [0, 2, 'tee', ['N', 'E', 'S'], 0],
  [1, 2, 'ramp', 'E', 0],
  [2, 2, 'ramp', 'E', 1],
  [3, 2, 'bridge', 0, 0],
  [4, 2, 'ramp', 'W', 1],
  [5, 2, 'ramp', 'W', 0],
  [6, 2, 'start', ['W'], 0],
  [0, 3, 'straight', ['N', 'S'], 0],
  [1, 3, 'filler', [], 1],
  [2, 3, 'filler', [], 1],
  [3, 3, 'straight', ['N', 'S'], 0],
  [4, 3, 'filler', [], 1],
  [5, 3, 'filler', [], 0],
  [6, 3, 'filler', [], 0],
  [1, 4, 'filler', [], 0],
  [2, 4, 'filler', [], 0],
  [3, 4, 'curve', ['N', 'E'], 0],
  [4, 4, 'tunnel', ['E', 'W'], 0],
  [5, 4, 'deadend', ['W'], 0],
  [6, 4, 'filler', [], 0],
].map(([c, r, type, o, lv]) => [
  c, r, type,
  typeof o === 'number' ? o : typeof o === 'string' ? DIR_NAME[o] : rotForConns(type, S(o)),
  lv,
]);

$('sampleBtn').addEventListener('click', () => editor.load(7, 5, SAMPLE));
$('clearBtn').addEventListener('click', () => editor.clear());

// ── design (de)serialisation ──
// One shape for localStorage persistence AND the cloud library.
function currentDesign() {
  return {
    cols: editor.cols,
    rows: editor.rows,
    tiles: [...editor.cells.entries()].map(([k, v]) => [...k.split(',').map(Number), v.type, v.rot, v.level || 0]),
    params: readParams(),
    colors: { body: bodyFil.name, groove: grooveFil.name, mode: colorMode },
    mode,
    lab: { ...lab },
    engrave: engraveText,
    ball: { ...ball },
    engraveOpts: { ...engraveOpts },
    sizeLabel: mode === 'lab' && labModel
      ? `${Math.round(labModel.size.w)}×${Math.round(labModel.size.d)}mm`
      : `${editor.cols * readParams().cellMM}×${editor.rows * readParams().cellMM}mm`,
  };
}

function applyDesign(data) {
  if (!data || !Array.isArray(data.tiles)) return false;
  const p = data.params || {};
  if (p.cellMM) inputs.cell.value = p.cellMM;
  if (p.marbleD) inputs.marble.value = p.marbleD;
  if (p.grooveDepth) inputs.depth.value = p.grooveDepth;
  if (p.baseH) inputs.base.value = p.baseH;
  if (p.levelMM) inputs.level.value = p.levelMM;
  if (data.colors) {
    bodyFil = findFilament(data.colors.body);
    grooveFil = findFilament(data.colors.groove);
    if (['single', 'double'].includes(data.colors.mode)) setColorMode(data.colors.mode);
  }
  if (['none', 'grips', 'paddle', 'custom'].includes(p.handleMode)) setHandleMode(p.handleMode);
  if (typeof p.roundEdges === 'boolean') setRoundEdges(p.roundEdges);
  editor.customHandles = Array.isArray(p.customHandles)
    ? p.customHandles.filter((h) => h && h.shape && Number.isInteger(h.c) && Number.isInteger(h.r) && h.d >= 0 && h.d <= 3)
    : [];
  const dim = (v, d) => Math.max(2, Math.min(12, Math.round(+v) || d));
  editor.load(dim(data.cols, 5), dim(data.rows, 4), data.tiles);
  if (data.lab) lab = normalizeLab({ ...LAB_DEFAULTS, ...data.lab });
  engraveText = cleanEngraveText(data.engrave);
  $('engraveInput').value = engraveText;
  engraveOpts = normalizeEngrave(data.engraveOpts);
  ball = normalizeBall(data.ball);
  syncBallControls();
  syncEngraveControls();
  setMode(data.mode === 'lab' ? 'lab' : 'tiles');
  applyColors();
  return true;
}

// small 2D board snapshot for library cards
function renderThumbnail() {
  if (mode === 'lab' && labModel) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 280;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#f4f1e9';
    ctx.fillRect(0, 0, 280, 280);
    drawLabyrinth(ctx, labModel, { x: 8, y: 8, w: 264, h: 264 });
    return cv.toDataURL('image/jpeg', 0.82);
  }
  const S = Math.max(14, Math.floor(280 / Math.max(editor.cols, editor.rows)));
  const cv = document.createElement('canvas');
  cv.width = editor.cols * S;
  cv.height = editor.rows * S;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#f4f1e9';
  ctx.fillRect(0, 0, cv.width, cv.height);
  for (const [k, cell] of editor.cells) {
    const [c, r] = k.split(',').map(Number);
    drawTile(ctx, cell.type, cell.rot, c * S, r * S, S);
  }
  return cv.toDataURL('image/jpeg', 0.82);
}

// ── labyrinth mode ──
// A generated maze with thin, tall walls (square or circular). Settings live
// in `lab`; the generated model is rebuilt whenever they change.
let mode = 'tiles';
let lab = { ...LAB_DEFAULTS };
let labModel = null;
let showSolution = false;
const labCanvas = $('labCanvas');

// ── labyrinth sliders ──
// Built from one table so every setting gets the same icon + slider + value
// + reset layout. `group` picks the panel section, `only` hides it for the
// other shape.
const LAB_SLIDERS = [
  { key: 'cols', group: 'size', label: 'Columns', icon: 'columns-3', min: 3, max: 40, step: 1, only: 'rect' },
  { key: 'rows', group: 'size', label: 'Rows', icon: 'rows-3', min: 3, max: 40, step: 1, only: 'rect' },
  { key: 'rings', group: 'size', label: 'Rings', icon: 'target', min: 2, max: 20, step: 1, only: 'circle' },
  { key: 'holes', group: 'play', label: 'Trap holes', icon: 'circle-dot', min: 0, max: 60, step: 1,
    title: 'Holes beside the solution path — miss the turn and the marble drops' },
  { key: 'loops', group: 'play', label: 'Loops', icon: 'repeat', min: 0, max: 60, step: 5, unit: '%',
    title: 'Share of dead ends opened into loops' },
  { key: 'boardSize', group: 'dims', label: 'Board size', icon: 'ruler', min: 80, max: 300, step: 5, unit: 'mm',
    title: 'Outer size across the longest side — the ball is sized to fit' },
  { key: 'wallH', group: 'dims', label: 'Wall height', icon: 'move-vertical', min: 3, max: 60, step: 0.5, unit: 'mm' },
  { key: 'wallT', group: 'dims', label: 'Wall thick', icon: 'move-horizontal', min: 1.2, max: 8, step: 0.1, unit: 'mm' },
  { key: 'floorT', group: 'dims', label: 'Floor', icon: 'layers', min: 1.6, max: 12, step: 0.5, unit: 'mm' },
];

const sliderEls = new Map(); // key → { root, input, value }
for (const cfg of LAB_SLIDERS) {
  const root = document.createElement('div');
  root.className = 'slider-row' + (cfg.only === 'rect' ? ' lab-rect-only' : cfg.only === 'circle' ? ' lab-circle-only' : '');
  if (cfg.title) root.title = cfg.title;
  root.innerHTML = `
    <label class="slider">
      <i data-lucide="${cfg.icon}" class="slider-icon"></i>
      <span class="slider-label">${cfg.label}</span>
      <span class="slider-value mono"></span>
      <input type="range" min="${cfg.min}" max="${cfg.max}" step="${cfg.step}" aria-label="${cfg.label}" />
    </label>
    <button type="button" class="slider-reset" title="Reset to default" aria-label="Reset ${cfg.label}"><i data-lucide="rotate-ccw"></i></button>`;
  document.querySelector(`[data-sliders="${cfg.group}"]`).appendChild(root);
  const input = root.querySelector('input');
  const value = root.querySelector('.slider-value');
  sliderEls.set(cfg.key, { root, input, value, cfg });

  input.addEventListener('input', () => {
    lab[cfg.key] = +input.value;
    paintSlider(cfg.key);
    scheduleRegen();
  });
  root.querySelector('.slider-reset').addEventListener('click', () => {
    lab[cfg.key] = LAB_DEFAULTS[cfg.key];
    regenLab();
  });
}

function paintSlider(key) {
  const { input, value, cfg, root } = sliderEls.get(key);
  const v = lab[key];
  input.value = v;
  const pct = ((v - cfg.min) / (cfg.max - cfg.min)) * 100;
  const frac = Math.max(0, Math.min(1, pct / 100));
  root.style.setProperty('--p', `${frac * 100}%`);
  root.style.setProperty('--pn', String(frac));
  // "12 mm", "2.5 mm" — no trailing ".0", so labels keep their room
  value.textContent = `${+(+v).toFixed(1)}${cfg.unit ? `${cfg.unit === '%' ? '' : ' '}${cfg.unit}` : ''}`;
  root.classList.toggle('is-default', v === LAB_DEFAULTS[key]);
}

// Dragging regenerates live, at most once per frame; rounded walls on a
// big board take a few hundred ms, so wait for a short pause there.
let regenTimer = 0;
function scheduleRegen() {
  clearTimeout(regenTimer);
  const heavy = lab.corners === 'round' && (lab.shape === 'circle' ? lab.rings > 8 : lab.cols * lab.rows > 400);
  regenTimer = setTimeout(regenLab, heavy ? 180 : 16);
}

const seedInput = document.querySelector('[data-lab="seed"]');
seedInput.addEventListener('change', () => { lab.seed = +seedInput.value; regenLab(); });
$('labDiceBtn').addEventListener('click', () => {
  lab.seed = Math.floor(Math.random() * 1e6);
  regenLab();
  if (!$('viewerView').hidden) generateBtn.click();
});

$('modeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (b) { setMode(b.dataset.mode); save(); }
});

function setMode(m) {
  mode = m === 'lab' ? 'lab' : 'tiles';
  document.body.classList.toggle('mode-lab', mode === 'lab');
  for (const b of $('modeSeg').children) b.classList.toggle('on', b.dataset.mode === mode);
  refreshSlotRoles();
  showView('editor');
  if (mode === 'lab') regenLab();
  else onEditorChange();
}

function syncLabControls() {
  for (const key of sliderEls.keys()) paintSlider(key);
  seedInput.value = lab.seed;
  for (const b of [...$('labShapeSeg').children, ...$('labProShapeSeg').children]) b.classList.toggle('on', b.dataset.v === lab.shape);
  for (const b of $('labStyleSeg').children) b.classList.toggle('on', b.dataset.v === lab.style);
  for (const b of $('labCornerSeg').children) b.classList.toggle('on', b.dataset.v === lab.corners);
  document.body.classList.toggle('lab-circle', lab.shape === 'circle');
}

function regenLab() {
  lab = normalizeLab(lab);
  syncLabControls();
  labModel = buildLabyrinth(lab);
  lab.marbleD = labModel.lab.marbleD; // the ball size that makes the board fit
  syncBallControls();
  drawLabPreview();
  updateLabNote();
  save();
}

function drawLabPreview() {
  if (mode !== 'lab' || !labModel) return;
  const box = labCanvas.parentElement.getBoundingClientRect();
  const size = Math.max(300, Math.min(box.width, box.height) - 24);
  const dpr = window.devicePixelRatio || 1;
  labCanvas.width = size * dpr;
  labCanvas.height = size * dpr;
  labCanvas.style.width = `${size}px`;
  labCanvas.style.height = `${size}px`;
  const ctx = labCanvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size, size);
  drawLabyrinth(ctx, labModel, { x: 6, y: 6, w: size - 12, h: size - 12 }, { solution: showSolution });
}
window.addEventListener('resize', drawLabPreview);

function updateLabNote() {
  if (!labModel) return;
  const m = labModel;
  const w = Math.round(m.size.w), d = Math.round(m.size.d);
  const h = +(lab.floorT + lab.wallH).toFixed(1);
  $('boardDims').textContent = m.shape === 'circle' ? `Ø ${w} × ${h} mm` : `${w} × ${d} × ${h} mm`;
  const tooBig = Math.max(w, d) > 256;
  genNote.textContent =
    `${m.cells} cells · route ${m.path.length} · ${m.deadEnds} dead ends · ${m.holes.size} holes` +
    (tooBig ? ' · larger than a 256 mm bed' : '');
  generateBtn.disabled = false;
  issuesBadge.hidden = true;
  $('labHint').textContent = m.shapeFailed
    ? 'That outline is too small to hold a maze — add columns / rows. Showing a square board for now.'
    : `ball Ø ${m.lab.marbleD.toFixed(1)} mm · corridor ${m.spec.corridor.toFixed(1)} mm · rim ${m.spec.rimT} mm` +
      (m.fitMiss ? ` · can’t reach ${lab.boardSize} mm with this many cells — change columns / rows` : '');
}

$('labShapeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-v]');
  if (b) { lab.shape = b.dataset.v; regenLab(); }
});
// Pro outlines: four presets, or the largest outline of an uploaded SVG
$('labProShapeSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-v]');
  if (!b) return;
  if (b.dataset.v === 'custom') { $('labSvgInput').click(); return; }
  lab.shape = b.dataset.v;
  regenLab();
});
$('labSvgInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = ''; // let the same file be picked again
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) { toast('That SVG is too big — keep it under 2 MB.', 'error'); return; }
  try {
    lab.shapePts = outlineFromSVG(await file.text());
    lab.shape = 'custom';
    regenLab();
  } catch (err) {
    toast(err?.message ?? 'Could not read that SVG.', 'error');
  }
});
// ── ball ──
for (const [name, hex] of BALL_COLORS) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ball-swatch';
  b.dataset.hex = hex;
  b.title = name;
  b.setAttribute('aria-label', `${name} ball`);
  b.style.background = hex;
  $('ballSwatches').appendChild(b);
}
function syncBallControls() {
  $('ballToggle').checked = ball.include;
  $('ballSwatches').classList.toggle('is-off', !ball.include);
  for (const b of $('ballSwatches').children) b.classList.toggle('on', b.dataset.hex === ball.color);
  $('ballNote').textContent = ball.include
    ? `${ballName()} ball, Ø ${+ballDiameter().toFixed(1)} mm · ${IN_MAKERLAB ? 'comes on its own plate in the download' : 'in the same file, beside the board'}`
    : IN_MAKERLAB ? 'Comes on its own plate in the download' : 'Comes in the same file, beside the board';
  // the 3D marble shows the printed colour; otherwise it stays a glass marble
  viewer.setMarbleColor(ball.include ? hexToNum(ball.color) : null);
}
$('ballToggle').addEventListener('change', (e) => { ball.include = e.target.checked; syncBallControls(); save(); });
$('ballSwatches').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-hex]');
  if (!b) return;
  ball.color = b.dataset.hex;
  ball.include = true;
  syncBallControls();
  save();
});

// Engraving options: letter size, cut depth, and which colour the cut gets.
// With the 3D view open, changes re-cut the mesh after a short pause.
let engraveTimer = 0;
// Placing the name: drag it on the 3D model (or click a spot on a side or
// underneath). The viewer does the pointer work; these say what a point on
// the model means for the engraving and what to do when the name is dropped.
let engraveLayout = null; // { kind, w, h } of the last cut
let engraveFrameData = null; // the board's engravable faces (text-independent)
const engraveTool = {
  active: () => !!(engraveFrameData && engraveText.trim()),
  // a point on the model → where the name would go, or null
  hit(point, normal) {
    const t = engravePick(engraveFrameData, point, normal);
    return t ? { ...engraveSpot(engraveFrameData, { ...engraveOpts, ...t }), target: t } : null;
  },
  size() {
    const h = engraveLayout?.h ?? engraveOpts.size;
    return { w: engraveLayout?.w ?? h * 0.62 * engraveText.trim().length, h, text: engraveText.trim(), color: grooveFil.hex };
  },
  // is this spot on the name as it is cut now?
  near(spot) {
    const cur = engraveSpot(engraveFrameData, engraveOpts);
    const cutBelow = engraveLayout?.kind === 'bottom';
    if ((spot.side === 'bottom') !== (cur.side === 'bottom' || cutBelow)) return false;
    const c = cutBelow && cur.side !== 'bottom' ? engraveSpot(engraveFrameData, { ...engraveOpts, side: 'bottom' }) : cur;
    const d = spot.p.map((v, i) => v - c.p[i]);
    const dot = (a) => d[0] * a[0] + d[1] * a[1] + d[2] * a[2];
    const { w, h } = this.size();
    return Math.abs(dot(c.right)) <= w / 2 + 4 && Math.abs(dot(c.up)) <= h / 2 + 4;
  },
  drop(spot) {
    engraveOpts.side = spot.target.side;
    engraveOpts.pos = spot.target.pos;
    engraveChanged(0);
  },
};
viewer.setNameTool(engraveTool);
$('engraveCentre').addEventListener('click', () => { engraveOpts.pos = { x: 0, y: 0 }; engraveChanged(0); });
function engraveChanged(wait = 350) {
  syncEngraveControls();
  save();
  clearTimeout(engraveTimer);
  if (!$('viewerView').hidden) engraveTimer = setTimeout(() => generateBtn.click(), wait);
}
function syncEngraveControls() {
  for (const row of $('engraveOpts').querySelectorAll('[data-eng]')) {
    const key = row.dataset.eng;
    const input = row.querySelector('input');
    const v = engraveOpts[key];
    input.value = v;
    const frac = Math.max(0, Math.min(1, (v - +input.min) / (+input.max - +input.min)));
    row.style.setProperty('--p', `${frac * 100}%`);
    row.style.setProperty('--pn', String(frac));
    row.querySelector('.slider-value').textContent = `${+(+v).toFixed(1)} mm`;
    row.classList.toggle('is-default', v === ENGRAVE_DEFAULTS[key]);
  }
  for (const b of $('engraveColorSeg').children) b.classList.toggle('on', (b.dataset.v === 'accent') === engraveOpts.accent);
  for (const b of $('engraveSideSeg').children) b.classList.toggle('on', b.dataset.v === engraveOpts.side);
  $('engChipAccent').style.background = grooveFil.hex;
  $('engChipBase').style.background = bodyFil.hex;
  $('engraveOpts').classList.toggle('is-empty', !engraveText.trim());
}
for (const row of $('engraveOpts').querySelectorAll('[data-eng]')) {
  const key = row.dataset.eng;
  row.querySelector('input').addEventListener('input', (e) => {
    engraveOpts[key] = +e.target.value;
    engraveChanged();
  });
  row.querySelector('.slider-reset').addEventListener('click', () => {
    engraveOpts[key] = ENGRAVE_DEFAULTS[key];
    engraveChanged();
  });
}
$('engraveSideSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-v]');
  if (!b) return;
  engraveOpts.side = b.dataset.v;
  engraveOpts.pos = { x: 0, y: 0 };
  engraveChanged(0);
  // turn the model so the chosen face is in view
  if (engraveFrameData && !$('viewerView').hidden) viewer.lookAt(engraveSpot(engraveFrameData, engraveOpts));
});
$('engraveColorSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-v]');
  if (!b) return;
  engraveOpts.accent = b.dataset.v === 'accent';
  engraveChanged();
});
$('engraveInput').addEventListener('input', (e) => {
  engraveText = cleanEngraveText(e.target.value);
  if (e.target.value !== engraveText) e.target.value = engraveText;
  engraveChanged();
});
$('proBtn').addEventListener('click', async () => {
  if (isUnlocked()) return;
  if (await ensureAccess()) toast('Maze Foundry Pro unlocked — enjoy!', 'success');
});

$('labStyleSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-v]');
  if (b) { lab.style = b.dataset.v; regenLab(); }
});
$('labCornerSeg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-v]');
  if (!b) return;
  lab.corners = b.dataset.v;
  regenLab();
  if (!$('viewerView').hidden) generateBtn.click(); // update the 3D view in place
});
$('labNewBtn').addEventListener('click', () => {
  lab.seed = Math.floor(Math.random() * 1e6);
  regenLab();
  if (!$('viewerView').hidden) generateBtn.click();
});
$('labSolveBtn').addEventListener('click', (e) => {
  showSolution = !showSolution;
  e.currentTarget.setAttribute('aria-pressed', String(showSolution));
  drawLabPreview();
});

function generateLab() {
  if (!labModel) regenLab();
  const built = buildLabyrinthMesh(labModel);
  const { marble } = built;
  const engraved = withEngraving(built.geometry, lab.floorT - labModel.spec.pocketD, labModel.spec.rimT);
  const geometry = engraved.geometry;
  const keepView = !$('viewerView').hidden; // re-cut in place: don't move the camera
  viewer.show(geometry, marble, keepView);
  showView('viewer');
  const tris = geometry.index.count / 3;
  $('viewerInfo').textContent =
    `${$('boardDims').textContent} · ball Ø ${lab.marbleD.toFixed(1)} mm · ${labModel.holes.size} trap holes${engraved.note} · ` +
    `${tris.toLocaleString()} triangles · drag to orbit`;
  if (!keepView) viewer.fit();
}

// ── persistence ──
// localStorage can throw inside a third-party iframe (blocked/partitioned
// storage, quota); persistence is a convenience, so never let it break the UI.
function save() {
  storage.set(JSON.stringify(currentDesign()));
}

function restore() {
  try {
    const raw = storage.get();
    return raw ? applyDesign(JSON.parse(raw)) : false;
  } catch {
    return false;
  }
}

// ── boot ──
initLibrary({
  currentDesign,
  applyDesign,
  renderThumbnail,
  gotoStudio: () => { location.hash = '#/'; },
});
if (!restore()) {
  editor.load(7, 5, SAMPLE);
  setMode('lab'); // first visit opens on the Labyrinth
}
applyColors();
refreshIcons();
route();
