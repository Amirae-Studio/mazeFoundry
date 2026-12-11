// Thin wrapper around the MakerLab App SDK (src/lib/index.js, v1.1.0).
// Only used when the app runs inside MakerLab (see env.js). Everything here
// degrades to native browser behaviour in the standalone site.

import { createMakerLabSDK, BridgeError, ERROR_CODE } from './lib/index.js';
import { APP_ID, IN_MAKERLAB } from './env.js';

let sdk = null;
let readyPromise = null;

// The paid function point for the Pro features (Tile builder, shaped boards,
// engraving). MakerLab registers it as `<appId>:pro`; the SDK takes the short
// suffix. The commercial license is the reserved key `commercial_eeee`.
//
// Owner's decision: a commercial-license holder also gets Pro. NOTE: the
// MakerLab docs say owning `commercial_eeee` "does not grant any other
// feature", and V1.1.0 was rejected over commercial unlocking Pro — this may
// be flagged again in review. To undo it, set COMMERCIAL_INCLUDES_PRO = false.
export const PRO_KEY = 'pro';
export const COMMERCIAL_KEY = 'commercial_eeee';
const COMMERCIAL_INCLUDES_PRO = true;
const includesPro = (functionKey) => COMMERCIAL_INCLUDES_PRO && functionKey === PRO_KEY;

export function initMakerLab({ onStateChange, onPaymentChange } = {}) {
  if (!IN_MAKERLAB) return Promise.resolve(null);
  if (readyPromise) return readyPromise;

  sdk = createMakerLabSDK({ appId: APP_ID });
  readyPromise = sdk
    .init({
      // the bundle is small, but give slow connections some headroom
      timeout: 20000,
      onDisconnect: () => onStateChange?.('disconnected'),
      onError: (err) => console.error('[MakerLab] runtime error', err),
      onPaymentChange: (event) => onPaymentChange?.(event),
    })
    .then((ctx) => {
      onStateChange?.('ready');
      return ctx;
    })
    .catch((err) => {
      console.error('[MakerLab] init failed', err);
      onStateChange?.('error', err);
      return null;
    });

  window.addEventListener('pagehide', () => sdk?.destroy());
  return readyPromise;
}

export function isReady() {
  return !!sdk && sdk.state === 'ready';
}

function can(capability) {
  return isReady() && (sdk.context?.capabilities.includes(capability) ?? false);
}

export async function toast(message, type = 'info') {
  if (can('toast')) {
    try { await sdk.toast({ message, type }); } catch (err) { console.warn('[MakerLab] toast failed', err); }
    return;
  }
  if (!IN_MAKERLAB) alert(message);
  else console.warn('[MakerLab]', message);
}

// confirm() / alert() are blocked in MakerLab's iframe sandbox (no
// allow-modals), so ask through the host dialog instead.
export async function confirmAction({ title, content, confirmText = 'OK', cancelText = 'Cancel' }) {
  if (!IN_MAKERLAB) return window.confirm(content);
  if (!can('dialog')) return false;
  try {
    const res = await sdk.dialog({ title, content, variant: 'confirm', confirmText, cancelText });
    return res.confirmed;
  } catch (err) {
    console.warn('[MakerLab] dialog failed', err);
    return false;
  }
}

// Hands artifacts to the host. Returns true on success. The host shows its
// own UI for cancellation and an exhausted export quota, so those stay silent.
export async function exportArtifacts(artifacts, extra = {}) {
  if (!can('export')) {
    await toast(isReady() ? 'Export is not enabled for this app.' : 'Not connected to MakerLab — reload the page and try again.', 'error');
    return false;
  }
  try {
    const result = await sdk.export({ artifacts, ...extra });
    if (result.success) return true;
    if (result.errorCode !== ERROR_CODE.EXPORT_USER_CANCELLED) {
      await toast(`Export failed: ${result.errorMessage ?? result.errorCode}`, 'error');
    }
    return false;
  } catch (err) {
    if (err instanceof BridgeError && err.code === ERROR_CODE.EXPORT_USER_CANCELLED) return false;
    const msg = err instanceof BridgeError ? `[${err.code}] ${err.message}` : String(err?.message ?? err);
    await toast(`Export failed: ${msg}`, 'error');
    return false;
  }
}

// Display only — whether to draw a feature as unlocked. Never a gate: the
// real check is ensureAccess(), which the host verifies.
export function isUnlocked(functionKey = PRO_KEY) {
  if (!IN_MAKERLAB) return true; // the standalone site has no paid features
  try {
    if (!isReady()) return false;
    return sdk.isUnlocked(functionKey) || (includesPro(functionKey) && sdk.isUnlocked(COMMERCIAL_KEY));
  } catch { return false; }
}

// Ask the host for access before running a paid feature. Resolves true only
// when the host grants it; the host shows the purchase flow itself when the
// user hasn't bought the feature yet. Never unlocks on an error.
export async function ensureAccess(functionKey = PRO_KEY) {
  if (!IN_MAKERLAB) return true;
  if (!can('requestAccess')) {
    await toast(isReady() ? 'Purchases are not enabled for this app.' : 'Not connected to MakerLab — reload the page and try again.', 'error');
    return false;
  }
  try {
    // a commercial-license holder: let the host verify that license instead
    // (it resolves without a payment window when the license is owned)
    let key = functionKey;
    try { if (includesPro(functionKey) && !sdk.isUnlocked(functionKey) && sdk.isUnlocked(COMMERCIAL_KEY)) key = COMMERCIAL_KEY; } catch { /* fall back to Pro */ }
    await sdk.requestAccess(key);
    return true;
  } catch (err) {
    const code = err instanceof BridgeError ? err.code : null;
    if (code === ERROR_CODE.PAYMENT_CANCELLED) return false; // the user backed out: say nothing
    const message =
      code === ERROR_CODE.PAYMENT_FAILED ? 'Payment didn’t go through — nothing was charged. Please try again.'
      : code === ERROR_CODE.ACCESS_DENIED ? 'This is a Pro feature — unlock Maze Foundry Pro to use it.'
      : 'Couldn’t check your Pro access. Please try again in a moment.';
    console.warn('[MakerLab] requestAccess failed', err);
    await toast(message, code === ERROR_CODE.ACCESS_DENIED ? 'info' : 'error');
    return false;
  }
}
