import { supabase, isConfigured } from './supabase.js';

// Auth + download-unlock state. Sign-in is Google OAuth only (no email
// confirmation flows). Downloads are gated by an access code that supporters
// get on MakerWorld; redemption is validated server-side by the
// redeem_access_code RPC (see supabase/schema.sql), so the client never sees
// or checks codes itself.

export const auth = {
  user: null,
  unlocked: false,
  ready: false,
  listeners: new Set(),

  onChange(fn) {
    this.listeners.add(fn);
  },

  emit() {
    for (const fn of this.listeners) fn(this);
  },

  async init() {
    if (!isConfigured) {
      this.ready = true;
      this.emit();
      return;
    }
    const { data } = await supabase.auth.getSession();
    this.user = data.session?.user ?? null;
    await this.refreshUnlock();
    this.ready = true;
    this.emit();

    supabase.auth.onAuthStateChange(async (_event, session) => {
      const next = session?.user ?? null;
      if (next?.id === this.user?.id) return; // token refreshes etc.
      this.user = next;
      await this.refreshUnlock();
      this.emit();
    });
  },

  async refreshUnlock() {
    if (!this.user) {
      this.unlocked = false;
      return;
    }
    const { data, error } = await supabase.from('redemptions').select('code').limit(1);
    this.unlocked = !error && !!data?.length;
  },

  signIn() {
    return supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin },
    });
  },

  async signOut() {
    await supabase.auth.signOut();
  },

  async redeem(rawCode) {
    const code = (rawCode || '').trim();
    if (!code) return { ok: false, message: 'Enter your access code.' };
    const { data, error } = await supabase.rpc('redeem_access_code', { p_code: code });
    if (error) return { ok: false, message: 'Could not reach the server — try again.' };
    if (data === 'ok' || data === 'already_unlocked') {
      this.unlocked = true;
      this.emit();
      return { ok: true };
    }
    const messages = {
      invalid: 'That code is not valid — check it against your MakerWorld message.',
      exhausted: 'That code has already been used.',
      not_signed_in: 'Please sign in first.',
    };
    return { ok: false, message: messages[data] || 'Could not redeem the code.' };
  },

  // downloads stay open when Supabase is not configured (local development)
  canDownload() {
    return !isConfigured || (this.user && this.unlocked);
  },
};
