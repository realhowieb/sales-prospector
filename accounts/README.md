# HS Finest accounts (accounts.hsfinest.com)

One sign-in for the HS Finest apps, on Supabase Auth (the same Supabase project as FirstKnock).
A static Next.js export, like FirstKnock's website.

| Page | What it does |
|---|---|
| `/login/` | Sign in, sign up, or send a reset link. `?next=` is where to go afterwards (HS Finest sites only), `?app=` names the app in the heading, `?signup=1` opens sign-up, `?trade=` is saved on the new account for FirstKnock. |
| `/reset/` | Set a new password (from the reset email, or "Change password"). |
| `/oauth/consent/` | Supabase's OAuth 2.1 server sends TollGuard (and later Stock Scanner) here to approve signing in. |
| `/logout/` | Signs out of every HS Finest app and device (`?scope=local`: this browser only). |
| `/` | The signed-in account: email, apps, change password, sign out. |

## How each app signs in

- **FirstKnock**, **Payday** and **Crew** (same Supabase project): the session is a cookie on `.hsfinest.com`
  (`@supabase/ssr`), shared by accounts.hsfinest.com, firstknock.hsfinest.com, payday.hsfinest.com and crew.hsfinest.com. Sign in on either,
  you're signed in on both. People already signed in to FirstKnock are moved over automatically.
- **TollGuard** (desktop app): OAuth 2.1 with PKCE and a loopback redirect
  (`http://127.0.0.1:53682/callback`). `tollguard.py --login`, or Settings in the dashboard.
- **Stock Scanner** (next): the same OAuth flow as TollGuard, as a confidential client.

## One-time setup

### 1. Supabase (the FirstKnock project)

Authentication settings in the Supabase dashboard:

1. **URL Configuration**
   - **Site URL**: `https://accounts.hsfinest.com`. Email links that don't name a page land here,
     and the OAuth consent page has to be on this host.
   - **Redirect URLs**: keep FirstKnock's entries and add `https://accounts.hsfinest.com/**`.
2. **OAuth Server**: turn it on, and set **Authorization path** to `/oauth/consent/`.
3. **OAuth Apps**: add **TollGuard**:
   - type **public** (no secret; it's a desktop app),
   - redirect URI exactly `http://127.0.0.1:53682/callback`,
   - copy the **client ID** into TollGuard (`DEFAULTS["client_id"]` in `hsfinest_account.py`, along
     with the project URL and anon key).
4. **Email templates** (optional): change "FirstKnock" to "HS Finest" in the wording, since the
   emails now come from the shared account.

### 2. Render

New **static site** from this repository:

- Root directory: `accounts`
- Build: `npm ci && npm run build`
- Publish: `out`
- Environment: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (same as FirstKnock's
  website) and `NEXT_PUBLIC_COOKIE_DOMAIN=.hsfinest.com`
- Custom domain `accounts.hsfinest.com` (add the CNAME Render shows at your DNS provider)

### 3. Turn it on for FirstKnock

On FirstKnock's website (Render static site), add `NEXT_PUBLIC_ACCOUNTS_URL=https://accounts.hsfinest.com`
and `NEXT_PUBLIC_COOKIE_DOMAIN=.hsfinest.com`, then redeploy. To roll back, remove
`NEXT_PUBLIC_ACCOUNTS_URL` and redeploy: FirstKnock goes back to its own sign-in pages.

Do step 3 after accounts.hsfinest.com is live, or FirstKnock's sign-in button leads nowhere.

## Local development

```bash
cp .env.example .env.local   # Supabase URL + anon key; leave NEXT_PUBLIC_COOKIE_DOMAIN blank
npm install
npm run dev                  # http://localhost:3100
```

Cookies ignore ports, so FirstKnock on `localhost:3000` with
`NEXT_PUBLIC_ACCOUNTS_URL=http://localhost:3100` shares the sign-in like production does.

## Security notes

- The shared cookie can be read by scripts on any `*.hsfinest.com` site. Only put sites you
  control on subdomains of hsfinest.com.
- `?next=` only accepts https hsfinest.com addresses, localhost and paths on this site.
