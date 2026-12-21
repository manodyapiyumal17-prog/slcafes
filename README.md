# CeylonCafe LK — Supabase PostgreSQL edition

This is the PostgreSQL conversion of the CeylonCafe full-stack project. The Express backend connects to a real PostgreSQL database using `pg`; it no longer uses SQLite or browser `localStorage` as the source of truth. Supabase supplies the managed Postgres database, GitHub stores the source, and Render runs the Node web service.

The uploaded one-file HTML prototype is kept as `original-prototype.html` for reference only. It is a browser-only demo and cannot securely connect to a database on its own. Deploy this full-stack project instead. Never put the Supabase database password, service-role key, or full database URI in browser code or a public GitHub repository. This conversion creates the PostgreSQL schema and stores new app data in Supabase; it does not automatically import rows from an existing SQLite database or a browser's localStorage. If you have real old records to preserve, upload the old SQLite database/export separately for a data-import step.

## Features

- Public Sri Lankan cafe directory, city search, cafe pages, menu categories, stock status and table QR links.
- Customer checkout and public reviews without customer registration.
- Server-side prices and availability checks; each order and its item snapshots are inserted together in a PostgreSQL transaction.
- Owner registration/login with scrypt password hashes and HTTP-only sessions.
- Owner endpoints scoped to the cafe owned by the signed-in account.
- New owner listings are `pending` and private until approved in the administrator dashboard; rejected owners can explicitly resubmit for review.
- Menu, stock, cafe profile, orders, table/QR links, review moderation and customer CSV export.
- Versioned PostgreSQL migrations run automatically under a database advisory lock, so simultaneous service starts do not race schema changes.
- PostgreSQL uses exact one-decimal service-charge percentages rather than binary floating-point values.
- App tables have RLS enabled and Supabase Data API grants revoked for `anon`, `authenticated` and `service_role`; the website's public routes are served by Express.
- No local database file is required; Render can use its ephemeral filesystem because user data lives in Supabase Postgres.

## Before you deploy

1. Create a Supabase project. For Sri Lanka, choose the Singapore / Southeast Asia region if it is available. Region choice is fixed for a project. The included Render Blueprint also targets Singapore to keep the app near the database.
2. In Supabase, open **Connect → Session Pooler** and copy its PostgreSQL URI on port `5432`. Use the session-pooler URI for Render's IPv4 network; do not use the Transaction Pooler on port `6543` or the direct endpoint for an IPv4-only connection.
3. Keep the database password private. If the password contains URI-reserved characters, percent-encode them in the connection string.
4. In Render, add the full URI as a **secret environment variable** named `DATABASE_URL`. Do not commit it into GitHub or send it in chat.
5. Add `ADMIN_EMAIL` and `ADMIN_PASSWORD` to Render Environment. Use a unique admin password between 16 and 256 characters.

The service reads `DATABASE_URL` and applies every unapplied migration from `database/migrations/` at startup. A PostgreSQL advisory lock serializes migrations across instances. There is no need to paste the SQL into Supabase SQL Editor manually.

This app does not call Supabase's REST/Data API. Migration `003_lock_down_supabase_data_api.sql` enables RLS and revokes Data API privileges on the app tables; it also removes automatic table/sequence grants to API roles for future objects created in `public` by this database role. Use a dedicated Supabase project for this app, or review those default-privilege changes if another service in the same project depends on public Data API access. You can additionally disable the Data API in Supabase if nothing else uses it.

## Deploy from GitHub to Render

1. Push this project to a GitHub repository. The included `.gitignore` excludes `.env` and dependency folders.
2. In Render, create a **Blueprint** from the repository, or create a Web Service using the same commands below.
3. The included `render.yaml` asks Render for a free web service and creates environment-variable prompts for `DATABASE_URL`, `ADMIN_EMAIL` and `ADMIN_PASSWORD`.
4. Set those three values directly in the Render dashboard. Do not put passwords in `render.yaml`.
5. Deploy. Render runs `npm ci --omit=dev`, then `npm start`; the Node service connects to Supabase and applies schema migrations.
6. Open the service's `onrender.com` URL. Check `/healthz` for `{ "ok": true, "database": "postgresql" }`.
7. Test owner signup, admin approval, customer checkout, orders in the owner portal and a QR link.

If the Blueprint UI does not prompt for a `sync: false` variable, set it in **Render → your service → Environment** before deploying. `DATABASE_URL` must be the Supabase Session Pooler URI with its actual password, configured only in Render's private environment settings.

## Docker deployment

The Docker image runs as the unprivileged `node` user and excludes `.env`, SQLite files, and development dependencies from the image. With Docker Compose available:

```bash
cp .env.example .env
# Edit .env with DATABASE_URL, ADMIN_EMAIL and ADMIN_PASSWORD.
docker compose up --build
```

The container listens on port `3000`; its health check uses `/healthz` and requires PostgreSQL to be reachable.

## Local setup

Requires Node.js 20.11+ and a reachable Postgres database (Supabase is fine).

```bash
cp .env.example .env
# Edit .env and set DATABASE_URL, ADMIN_EMAIL and ADMIN_PASSWORD.
npm install
npm start
```

Visit <http://localhost:3000>. In non-production mode, sample cafes are inserted by default and marked `SAMPLE LISTING`. They are illustrative demo content, not verified businesses. Set `SEED_DEMO_DATA=false` for a clean database. Do not seed demo cafes into a real launch unless you want them displayed.

Run the API integration test with:

```bash
npm test
```

Tests use an embedded PostgreSQL-compatible test database (`PGlite`); they do not connect to or modify your Supabase database.

## Environment variables

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Supabase PostgreSQL **Session Pooler** URI. Secret; set in `.env` locally or Render Environment. |
| `NODE_ENV` | Set to `production` on Render. Enables secure session cookies and production checks. |
| `PORT` | HTTP port from Render or local development (defaults to `3000`). |
| `ADMIN_EMAIL` | Platform administrator email. Server-side secret/config only. |
| `ADMIN_PASSWORD` | Platform administrator password; production requires 16–256 characters. Admin sessions expire after 12 hours; owner sessions after 14 days. |
| `PG_POOL_MAX` | PostgreSQL client connections per app instance (integer 1–10; defaults to `5`). |
| `SEED_DEMO_DATA` | Set `false` on production. In development, sample cafes are enabled by default. |

For remote hosts, the app forces TLS using `sslmode=require` and explicitly preserves node-postgres/libpq-compatible semantics; `sslmode=disable` cannot turn remote TLS off. `require` encrypts traffic but does not verify the server certificate. For certificate-chain and hostname verification, use `sslmode=verify-full`; add `sslrootcert=/path/to/your-ca.pem` to the URI if your environment needs a specific Supabase CA file. `sslmode=verify-ca` is also preserved, but node-postgres requires `sslrootcert` for it and it verifies the CA chain without checking the hostname; prefer `verify-full`. Localhost connections may be unencrypted for local development only. Never expose this variable to frontend JavaScript.

## Free-tier caveats

- Render Free web services can sleep after 15 minutes without inbound traffic and take time to wake. Render's local filesystem is ephemeral, so the database must remain external.
- Supabase Free projects may be paused after a period of low activity; check current plan limits and the Supabase dashboard regularly.
- Free hosting is suitable for testing or an early demo, not an always-on service or a guarantee of durable customer-data backups. Before collecting important customer data, arrange backups and consider paid database/web-service plans.
- Do not rely on the free database tier as your only copy of important order records. Periodically export data securely and verify the restore process.

## Database schema

The versioned files in `database/migrations/` create and evolve the schema (including exact numeric service-charge percentages):

- `users`, `cafes`, `menu_items`, `cafe_tables`
- `orders`, `order_items`, `reviews`
- `auth_sessions`, `schema_migrations`

Cafe/user isolation is enforced by the server's authenticated owner scope and cafe-specific SQL predicates. The Node service connects directly to PostgreSQL as the database owner; public customers use only the Express API. Migration `003` enables RLS (with no Supabase Data API policies) and revokes `anon`, `authenticated`, and `service_role` table grants. Customer names and optional phone numbers entered at checkout are stored with the cafe order so staff can fulfill it.

Before collecting real orders, publish a privacy notice that explains this sharing with the cafe, decide how long order/contact data should be retained, and configure secure backups and restore procedures. The project does not automatically delete historical orders or customer contacts.

## API overview

- `GET /api/cafes`, `GET /api/cafes/:id` — approved public cafe directory/menu.
- `POST /api/cafes/:id/orders`, `POST /api/cafes/:id/reviews` — guest ordering and feedback.
- `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout` — owner sessions.
- `/api/owner/*` — cafe-scoped merchant portal routes.
- `/api/admin/*` — administrator login, approval queue and cafe status.
- `GET /api/qr.svg?text=<absolute-URL>` — generated QR SVG.
- `GET /healthz` — Render health check and database readiness.
