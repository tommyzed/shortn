# egodevnull-shortener

Private, $0/month, abuse-resistant URL shortener at `https://s.egodevnull.com`:

- **Public Read-Only Redirect Service (`pages/`)**: Cloudflare Pages + `_worker.js` + KV (`LINKS`). Exposes no write endpoints; validates slugs before reading KV; returns `302` with `X-Robots-Tag: noindex, nofollow`.
- **Local-Only Chrome Extension (`extension/`)**: Unpublished Manifest V3 popup that creates, lists, and deletes short links directly via the Cloudflare KV REST API using a scoped token stored in `chrome.storage.local`.

## Local Development & Tests

```bash
npm install
npm test
```

## Deployment & Setup Runbook

### 1. Authenticate Wrangler & Create KV Namespace

```bash
npx wrangler login
npx wrangler kv namespace create LINKS
```

Copy the returned `id` into `pages/wrangler.toml` (replacing `REPLACE_WITH_KV_NAMESPACE_ID`). Note your Account ID (`npx wrangler whoami`) and KV Namespace ID.

> Tip: To look up your KV Namespace ID later, run `npx wrangler kv namespace list`, check **Storage & Databases → KV** in the Cloudflare Dashboard, or read `id` in `pages/wrangler.toml`.

### 2. Create & Deploy Cloudflare Pages Project

```bash
npx wrangler pages project create egodevnull-shortener --production-branch=main
npm run deploy
```

### 3. Bind `s.egodevnull.com` (Order Matters to Avoid 522 Errors)

> Note: `egodevnull.com` is registered at Porkbun, while authoritative DNS is hosted at **IONOS** (`ns1045.ui-dns.*`). Do **not** overwrite nameservers in Porkbun—add DNS records in IONOS.

1. In the Cloudflare Dashboard: **Workers & Pages → egodevnull-shortener → Custom domains → Set up a custom domain** → enter `s.egodevnull.com` → **Continue**.
2. In the IONOS Control Panel: **Domains & SSL → `egodevnull.com` (gear icon) → DNS → Add Record** → add:
   - **Type**: `CNAME`
   - **Host Name**: `s`
   - **Points to**: `egodevnull-shortener.pages.dev`
   - **TTL**: shortest option available (or default `1 hour`)
3. Confirm no conflicting `A`, `AAAA`, or `CNAME` records exist for `s`.
4. Verify propagation with `dig CNAME s.egodevnull.com +short` (should output `egodevnull-shortener.pages.dev.`), and wait 2–5 minutes until Cloudflare status changes from **Pending validation** to **Active**.
   - To bypass local DNS caching, query IONOS or Cloudflare directly: `dig @ns1045.ui-dns.com CNAME s.egodevnull.com +short` or `dig @1.1.1.1 CNAME s.egodevnull.com +short`.

### 4. Create Scoped Cloudflare API Token

1. Cloudflare Dashboard → **My Profile → API Tokens → Create Token → Create Custom Token**.
2. **Permissions**: `Account` → `Workers KV Storage` → `Edit`.
3. **Account Resources**: Include only your specific account.
4. **TTL (Recommended)**: Set a **1-year expiration**. Expiring or rotating this token never affects existing `s.egodevnull.com/*` redirects (the Pages Worker reads KV via its binding, not this token).
5. Copy the generated token.

### 5. Install & Configure the Local Chrome Extension

1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select the `extension/` folder.
4. Click the extension icon, open **Cloudflare Settings**, enter your **Account ID**, **KV Namespace ID**, and **API Token**, click **Save Settings**, then **Test Connection**.

### 6. Smoke Test

1. Shorten a URL (e.g., slug `test`) using the extension.
2. Verify `curl -i https://s.egodevnull.com/test` returns `302` with `Location` and `X-Robots-Tag: noindex, nofollow`.
3. Verify `curl -i https://s.egodevnull.com/robots.txt` returns `Disallow: /`.
4. Verify `curl -i -X POST https://s.egodevnull.com/test` returns `405`.
5. Delete the `test` slug from the extension's **Manage Existing Links** panel.
