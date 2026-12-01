import { createClient } from '@supabase/supabase-js';
import { IN_MAKERLAB } from './env.js';

// Configure via .env.local (see .env.local.example). When unconfigured the
// app runs in offline mode: no account UI and downloads stay open, so local
// development keeps working without a Supabase project.
//
// Inside MakerLab Supabase is always off: Google OAuth needs a top-level
// redirect, which the host's iframe sandbox blocks, and the host's CSP only
// allows backends declared (and reviewed) in config.json.
const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const isConfigured = Boolean(url && key) && !IN_MAKERLAB;
export const supabase = isConfigured ? createClient(url, key) : null;
