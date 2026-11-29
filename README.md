# TezMail — free temporary email (tezmail.xyz)
Receive-only temp mail on Cloudflare: Email Routing (catch-all) → Worker (`src/worker.js`) → D1 (`schema.sql`); site in `public/`; admin panel in `admin/` (Firebase Hosting).

Deploy (Cloudflare):
1. `npx wrangler d1 create tezmail` → put the id in wrangler.toml
2. `npx wrangler d1 execute tezmail --remote --file=schema.sql`
3. `npx wrangler deploy`, then add route/custom domain tezmail.xyz to the worker
4. Cloudflare → tezmail.xyz → Email → Email Routing → enable → Catch-all → Send to Worker `tezmail`
