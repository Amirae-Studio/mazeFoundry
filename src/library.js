import { supabase, isConfigured } from './supabase.js';
import { auth } from './auth.js';
import { refreshIcons } from './icons.js';
import { IN_MAKERLAB } from './env.js';
import { confirmAction, toast } from './makerlab.js';

// Community library + personal maze history, backed by the `mazes`,
// `maze_likes` and `profiles` tables (see supabase/community.sql).
// Rendered as full pages (#/community and #/mine — see route() in main.js).
// Saving opens a dialog (name + Private/Public); every save is a new snapshot.
//
// Inside MakerLab there is no account (Google sign-in can't run in the
// host's iframe), so "My mazes" is kept in this browser's localStorage
// instead: same cards, same Save dialog, no Community / likes / publishing.

const LOCAL = IN_MAKERLAB;
const LOCAL_KEY = 'maze-foundry-library';

const localLib = {
  list() {
    try {
      const rows = JSON.parse(localStorage.getItem(LOCAL_KEY) || '[]');
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  },
  write(rows) {
    // throws on quota / blocked storage; callers report it
    localStorage.setItem(LOCAL_KEY, JSON.stringify(rows));
  },
  insert(row) {
    const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.write([{ id, created_at: new Date().toISOString(), likes_count: 0, is_public: false, ...row }, ...this.list()]);
  },
  remove(id) {
    this.write(this.list().filter((r) => r.id !== id));
  },
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let deps;
let currentMode = 'community';
let myLikes = new Set();
let saveVis = 'private';

export function initLibrary(d) {
  deps = d;

  // save dialog
  $('saveCloudBtn').addEventListener('click', openSaveDialog);
  $('saveClose').addEventListener('click', closeSaveDialog);
  $('saveModal').addEventListener('click', (e) => { if (e.target === $('saveModal')) closeSaveDialog(); });
  $('saveSubmitBtn').addEventListener('click', submitSave);
  $('saveTitleInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitSave(); });
  $('visOptions').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-vis]');
    if (!b) return;
    saveVis = b.dataset.vis;
    for (const opt of $('visOptions').children) opt.classList.toggle('on', opt === b);
  });

  // re-render the open page after sign-in/out (e.g. OAuth redirect return)
  auth.onChange(() => {
    if (!$('libraryPage').hidden) loadPage();
  });
}

// called by the router with 'community' | 'mine'
export function openLibrary(mode) {
  currentMode = mode;
  $('libTitle').textContent = mode === 'mine' ? 'My mazes' : 'Community mazes';
  loadPage();
}

function setStatus(msg) {
  $('libStatus').textContent = msg || '';
}

function empty(html) {
  $('libGrid').innerHTML = `<div class="lib-empty">${html}</div>`;
  setStatus('');
}

async function loadPage() {
  const grid = $('libGrid');
  if (LOCAL) {
    const rows = localLib.list();
    grid.innerHTML = '';
    if (!rows.length) {
      empty('No saved mazes yet — hit <b>Save</b> (top right) in the studio. Mazes are kept in this browser.');
      return;
    }
    setStatus(`${rows.length} maze${rows.length === 1 ? '' : 's'} · saved in this browser`);
    for (const row of rows) grid.appendChild(card(row));
    refreshIcons();
    return;
  }
  if (!isConfigured) {
    empty('Supabase isn’t configured — see <b>SUPABASE_SETUP.md</b> to enable the community library.');
    return;
  }
  if (currentMode === 'mine' && !auth.user) {
    empty('Sign in (top right) to see your saved mazes.');
    return;
  }

  grid.innerHTML = '';
  setStatus('loading…');
  try {
    await refreshLikes();
    // profiles must be disambiguated: mazes relates to profiles both via
    // owner and through maze_likes — name the owner FK explicitly
    let query = supabase
      .from('mazes')
      .select('id, owner, title, data, thumbnail, is_public, likes_count, created_at, profiles!mazes_owner_fkey(display_name, avatar_url)')
      .order('created_at', { ascending: false })
      .limit(40);
    query = currentMode === 'community' ? query.eq('is_public', true) : query.eq('owner', auth.user.id);
    const { data, error } = await query;
    if (error) throw error;

    if (!data.length) {
      empty(currentMode === 'mine'
        ? 'No saved mazes yet — hit <b>Save</b> (top right) in the studio to start your history.'
        : 'Nothing published yet — be the first!');
      return;
    }
    setStatus(`${data.length} maze${data.length === 1 ? '' : 's'}`);
    for (const row of data) grid.appendChild(card(row));
    refreshIcons();
  } catch (err) {
    empty(err?.code === 'PGRST205'
      ? 'The library tables don’t exist yet — run <b>supabase/community.sql</b> in your Supabase SQL editor (see SUPABASE_SETUP.md step 3).'
      : 'Couldn’t load the library — check your connection and Supabase setup.');
  }
}

async function refreshLikes() {
  myLikes = new Set();
  if (!auth.user) return;
  const { data } = await supabase.from('maze_likes').select('maze_id');
  for (const r of data || []) myLikes.add(r.maze_id);
}

function card(row) {
  const mine = LOCAL ? false : auth.user && row.owner === auth.user.id; // local: no publish toggle
  const author = LOCAL ? { display_name: new Date(row.created_at).toLocaleDateString() } : row.profiles || {};
  const liked = myLikes.has(row.id);
  const p = row.data?.params || {};
  const size = row.data?.sizeLabel
    || (row.data?.cols && p.cellMM ? `${row.data.cols * p.cellMM}×${row.data.rows * p.cellMM}mm` : '');

  const el = document.createElement('div');
  el.className = 'maze-card';
  el.innerHTML = `
    ${row.thumbnail
      ? `<img class="maze-thumb" src="${esc(row.thumbnail)}" alt="">`
      : '<div class="maze-thumb"></div>'}
    <div class="maze-meta">
      <div class="maze-title" title="${esc(row.title)}">${esc(row.title)}</div>
      <div class="maze-sub mono">
        ${author.avatar_url ? `<img class="maze-ava" src="${esc(author.avatar_url)}" alt="" referrerpolicy="no-referrer">` : ''}
        <span>${esc(author.display_name || 'maker')}${size ? ` · ${size}` : ''}</span>
      </div>
    </div>
    <div class="maze-actions">
      <button type="button" class="card-btn like ${liked ? 'is-liked' : ''}" data-act="like"><i data-lucide="heart"></i> ${row.likes_count}</button>
      ${mine ? `<button type="button" class="card-btn" data-act="publish" title="Toggle community visibility">${row.is_public ? 'Public' : 'Private'}</button>` : ''}
      ${mine || LOCAL ? '<button type="button" class="card-btn danger" data-act="delete" title="Delete"><i data-lucide="trash-2"></i></button>' : ''}
      <button type="button" class="card-btn primary" data-act="open"><i data-lucide="folder-open"></i> Open</button>
    </div>`;
  el.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-act]');
    if (b) act(b.dataset.act, row, b);
  });
  return el;
}

async function act(action, row, btn) {
  if (action === 'open') {
    deps.applyDesign(row.data);
    deps.gotoStudio();
    return;
  }

  if (action === 'like') {
    if (!auth.user) { auth.signIn(); return; }
    const liked = myLikes.has(row.id);
    btn.disabled = true;
    const { error } = liked
      ? await supabase.from('maze_likes').delete().eq('maze_id', row.id).eq('user_id', auth.user.id)
      : await supabase.from('maze_likes').insert({ maze_id: row.id, user_id: auth.user.id });
    btn.disabled = false;
    if (error) return;
    liked ? myLikes.delete(row.id) : myLikes.add(row.id);
    row.likes_count = Math.max(0, row.likes_count + (liked ? -1 : 1));
    btn.classList.toggle('is-liked', !liked);
    btn.innerHTML = `<i data-lucide="heart"></i> ${row.likes_count}`;
    refreshIcons();
    return;
  }

  if (action === 'publish') {
    const next = !row.is_public;
    const { error } = await supabase.from('mazes').update({ is_public: next }).eq('id', row.id);
    if (!error) {
      row.is_public = next;
      btn.textContent = next ? 'Public' : 'Private';
    }
    return;
  }

  if (action === 'delete') {
    // confirmAction: native confirm() is blocked inside MakerLab's iframe
    const ok = await confirmAction({
      title: 'Delete maze?',
      content: `Delete “${row.title}” from your mazes?`,
      confirmText: 'Delete',
    });
    if (!ok) return;
    if (LOCAL) {
      try { localLib.remove(row.id); } catch { await toast('Couldn’t update browser storage.', 'error'); }
      loadPage();
      return;
    }
    const { error } = await supabase.from('mazes').delete().eq('id', row.id);
    if (!error) loadPage();
  }
}

// ── save dialog ──
function openSaveDialog() {
  if (!LOCAL) {
    if (!isConfigured) {
      toast('Supabase isn’t configured — see SUPABASE_SETUP.md.');
      return;
    }
    if (!auth.user) { auth.signIn(); return; }
  }

  const design = deps.currentDesign();
  if (!design.tiles.length && design.mode !== 'lab') {
    toast('Place some pieces first.', 'warning');
    return;
  }
  $('saveSub').textContent = LOCAL
    ? 'Saves a snapshot of the current board in this browser — find it under My mazes.'
    : 'Saves a snapshot of the current board to your account — every save is a new entry in your history.';
  $('saveTitleInput').value = design.mode === 'lab'
    ? `Labyrinth ${design.sizeLabel}`
    : `Maze ${design.cols * design.params.cellMM} × ${design.rows * design.params.cellMM} mm`;
  saveVis = 'private';
  for (const opt of $('visOptions').children) opt.classList.toggle('on', opt.dataset.vis === 'private');
  $('saveErr').textContent = '';
  $('saveModal').hidden = false;
  $('saveTitleInput').focus();
  $('saveTitleInput').select();
}

function closeSaveDialog() {
  $('saveModal').hidden = true;
}

async function submitSave() {
  const design = deps.currentDesign();
  const title = $('saveTitleInput').value.trim() || 'Untitled maze';
  const submit = $('saveSubmitBtn');
  submit.disabled = true;
  submit.textContent = 'Saving…';

  let error = null;
  if (LOCAL) {
    try {
      localLib.insert({ title, data: design, thumbnail: deps.renderThumbnail() });
    } catch (err) {
      error = err;
    }
  } else {
    ({ error } = await supabase.from('mazes').insert({
      owner: auth.user.id,
      title,
      data: design,
      thumbnail: deps.renderThumbnail(),
      is_public: saveVis === 'public',
    }));
  }

  submit.disabled = false;
  submit.textContent = 'Save maze';
  if (error) {
    $('saveErr').textContent = LOCAL
      ? 'Couldn’t save — browser storage is full or blocked. Delete a few saved mazes and retry.'
      : 'Couldn’t save — try again.';
    return;
  }

  closeSaveDialog();
  const btn = $('saveCloudBtn');
  btn.classList.add('saved');
  btn.querySelector('.save-label').textContent = 'Saved ✓';
  setTimeout(() => {
    btn.classList.remove('saved');
    btn.querySelector('.save-label').textContent = 'Save';
  }, 1800);
  if (!$('libraryPage').hidden) loadPage();
}
