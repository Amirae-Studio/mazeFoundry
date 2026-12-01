// Thin wrapper around the MakerLab App SDK (src/lib/index.js, v1.1.0).
// Only used when the app runs inside MakerLab (see env.js). Everything here
// degrades to native browser behaviour in the standalone site.

import { createMakerLabSDK, BridgeError, ERROR_CODE } from './lib/index.js';
import { APP_ID, IN_MAKERLAB } from './env.js';

let sdk = null;
let readyPromise = null;

export function initMakerLab({ onStateChange } = {}) {
  if (!IN_MAKERLAB) return Promise.resolve(null);
  if (readyPromise) return readyPromise;

  sdk = createMakerLabSDK({ appId: APP_ID });
  readyPromise = sdk
    .init({
      // the bundle is small, but give slow connections some headroom
      timeout: 20000,
      onDisconnect: () => onStateChange?.('disconnected'),
      onError: (err) => console.error('[MakerLab] runtime error', err),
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
