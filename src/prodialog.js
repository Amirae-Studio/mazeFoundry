// The Pro paywall: shown inside the app before the Pro payment, when the user
// owns neither Pro nor the commercial license. Resolves to which purchase the
// user picked — 'pro' or 'commercial' — or null when they close it. The host
// still runs the payment itself (requestAccess) after this.

const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>';
const FEATURES = [
  ['Tile builder', 'design your own marble run, tile by tile'],
  ['Custom shapes', 'heart, hexagon, star, shield or your own SVG'],
  ['Name engraving', 'on any side or underneath, drag it into place'],
];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

let open = null;

export function showProDialog({ reason = '', proPrice = '', commercialPrice = '', devNote = '' } = {}) {
  if (open) return open;
  open = new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'pro-dialog-back';
    back.innerHTML = `
      <div class="pro-dialog" role="dialog" aria-modal="true" aria-labelledby="proDialogTitle">
        <button type="button" class="pro-dialog-x" data-pick="" aria-label="Close">${CLOSE}</button>
        <div class="pro-dialog-head">
          <span class="pro-dialog-pill">PRO</span>
          <h2 id="proDialogTitle">Unlock Maze Foundry Pro</h2>
          ${reason ? `<p class="pro-dialog-why">${esc(reason)} ${/,/.test(reason) ? 'need' : 'needs'} Pro.</p>` : ''}
        </div>
        <ul class="pro-dialog-list">
          ${FEATURES.map(([t, d]) => `<li><span class="pro-dialog-tick">${CHECK}</span><span><b>${t}</b><small>${d}</small></span></li>`).join('')}
        </ul>
        <button type="button" class="pro-dialog-buy" data-pick="pro">
          <span>Get Pro</span>${proPrice ? `<span class="pro-dialog-price">${esc(proPrice)}</span>` : ''}
        </button>
        <p class="pro-dialog-once">One-time purchase · yours to keep</p>
        <button type="button" class="pro-dialog-alt" data-pick="commercial">
          <span><b>Selling prints?</b><small>Commercial License — Pro included, plus commercial use</small></span>
          ${commercialPrice ? `<span class="pro-dialog-alt-price">${esc(commercialPrice)}</span>` : ''}
        </button>
        <button type="button" class="pro-dialog-later" data-pick="">Not now</button>
        ${devNote ? `<p class="pro-dialog-dev">${esc(devNote)}</p>` : ''}
      </div>`;
    const done = (pick) => {
      document.removeEventListener('keydown', onKey, true);
      back.classList.remove('is-in');
      setTimeout(() => back.remove(), 160);
      open = null;
      resolve(pick || null);
    };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(null); } };
    back.addEventListener('click', (e) => {
      if (e.target === back) return done(null);
      const b = e.target.closest('[data-pick]');
      if (b) done(b.dataset.pick);
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(back);
    void back.offsetWidth; // start the fade-in without waiting for a frame
    back.classList.add('is-in');
    back.querySelector('.pro-dialog-buy').focus();
  });
  return open;
}
