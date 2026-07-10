import { createClient } from '@supabase/supabase-js';

// Configure via .env.local (see .env.local.example). When unconfigured the
// app runs in offline mode: no account UI and downloads stay open, so local
// development keeps working without a Supabase project.
const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY;

export const isConfigured = Boolean(url && key);
export const supabase = isConfigured ? createClient(url, key) : null;
