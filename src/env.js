// Where is the app running?
//
// MakerLab loads the app in a sandboxed iframe and appends ?appId=…&lang=… to
// the URL. In that mode the host owns exports, quota and payments, and things
// a sandboxed iframe can't do (OAuth redirects, popups, native confirm/alert,
// <a download>) are switched off. Anywhere else the app runs as the
// standalone website with Supabase accounts and the community library.

const params = new URLSearchParams(window.location.search);

export const APP_ID = params.get('appId') || '';
export const LANG = params.get('lang') || 'en';

function isFramed() {
  try {
    return window.self !== window.top;
  } catch {
    return true; // cross-origin parent → definitely framed
  }
}

export const IN_MAKERLAB = Boolean(APP_ID) && isFramed();
