# Supabase setup — login + access-code gated downloads

The app runs fine without Supabase ("cloud off" chip, downloads open). To turn
on Google sign-in and MakerWorld access-code gating:

## 1. Create the project
1. [supabase.com](https://supabase.com) → New project.
2. Project Settings → **API**: copy the **Project URL** and **anon public key**.
3. In this repo: `cp .env.local.example .env.local`, paste both values, restart `npm run dev`.

## 2. Enable Google sign-in
1. [Google Cloud Console](https://console.cloud.google.com/apis/credentials) →
   Create OAuth client ID (type: Web application).
   - Authorized redirect URI: `https://YOUR-PROJECT-REF.supabase.co/auth/v1/callback`
2. Supabase → Authentication → Providers → **Google**: enable, paste the
   Client ID + Secret.
3. Supabase → Authentication → **URL Configuration**:
   - Site URL: `http://localhost:5173` (change to your production URL when you deploy)
   - Add both dev and production URLs to **Redirect URLs**.

## 3. Create the tables + redeem function
Supabase → SQL Editor → paste the whole of [`supabase/schema.sql`](supabase/schema.sql) → Run.

Then run [`supabase/community.sql`](supabase/community.sql) the same way — it adds:

- **`profiles`** — public mirror of `auth.users` (name + avatar), auto-created by
  a trigger on signup and backfilled for existing users. Needed because
  community cards must show *other* users' names, and `auth.users` is not
  readable from the browser.
- **`mazes`** — each ☁ Save stores a design snapshot (your creation history).
  Private by default; the owner can flip snapshots to Public, which lists them
  in the Community tab for everyone (enforced by RLS, not the client).
  Thumbnails are small JPEG data URLs rendered client-side — no storage bucket
  needed.
- **`maze_likes`** — one like per user per maze; a trigger keeps
  `mazes.likes_count` in sync.

Security model:
- `access_codes` has RLS enabled with **no policies** — clients can never read
  or enumerate codes.
- The only path is the `redeem_access_code` RPC (SECURITY DEFINER), which
  validates the code server-side and records a redemption for that user.
- `redemptions` is readable only by the owning user — that row is what unlocks
  downloads on their account, permanently.

## 4. Issue access codes (per MakerWorld supporter)
SQL Editor:

```sql
insert into public.access_codes (code, note) values ('MAZE-7F3K9Q', 'makerworld order #1234');

-- or a batch of 10 random ones:
insert into public.access_codes (code)
select 'MAZE-' || upper(substr(md5(random()::text), 1, 6)) from generate_series(1, 10)
returning code;
```

Send each supporter their code (codes are single-use by default; bump
`max_uses` for shared codes).

## 5. Update the MakerWorld link
The unlock dialog links to `https://makerworld.com/` — replace it in
`index.html` (`.makerworld-link`) with your actual model page URL.

## User flow
1. Visitor designs freely; **Generate 3D mesh** and the viewer are open to all.
2. Clicking **Export 3MF / STL** while locked opens the unlock dialog.
3. They sign in with Google, enter the access code from your MakerWorld page.
4. The RPC validates + burns the code; downloads unlock for that account forever
   (shown as a ✓ badge in the top bar).
