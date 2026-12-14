# Parallel Cloudflare Pages deployment

This is a static browser application, not a Next.js or Node server. Supabase
continues to supply Auth, Postgres RPCs, storage and billing Edge Functions.
There are no Vercel API routes in this checkout. Cloudflare server functions
are unnecessary for this frontend. Never copy server secrets into Pages.

## Pages settings

- Repository: `okana123456/Wamama-Pamoja-Enterprise` only.
- Production branch: `main`; root: repository root; framework: None.
- Build command: `node scripts/build-pages.cjs`.
- Output directory: `dist`.
- No environment variables are required by the static build. The existing public
  Supabase endpoint and anon key are browser configuration, not server secrets.
- Keep Vercel connected. Its current configuration is unchanged.

The build copies an explicit allowlist and includes a real 404 page to prevent
missing private-file URLs falling back to a successful application response.
SQL, `.Rhistory`, support documents, tests, git files and Edge Function sources
are excluded. Do not replace this with a repository-wide copy command.

## Authentication and payments

The browser's `authRedirectUrl()` uses the current origin and pathname. Retain
the existing Supabase Site URL and existing redirect entries. Add the final
production Pages origin with a trailing slash to the Auth redirect allowlist.
Do not grant preview wildcard origins access unless explicitly needed.
Password sign-in uses the same existing database and staff accounts; sessions
are origin-specific, so staff must sign in again on the new address.

Billing calls `start-billing-payment` on the existing Supabase project.
The diagnostics source constructs the callback at
`SUPABASE_URL/functions/v1/billing-payment-callback`, independently of the
website origin. Do not modify payment callback registrations or payment secrets
for this hosting addition. Confirm the deployed function's CORS permits the
Pages origin; do not submit real payments as a deployment test.

## Installation and updates

Install from the final Pages address. The manifest uses `/` for its id, start
URL and scope, so the installed shortcut stays on the origin where installed.
An old Vercel shortcut will continue to open Vercel; install again from Pages
to use the new address. Both remain usable.

The sign-in screen and sidebar have Install app buttons. Supported browsers
show the installation prompt; other browsers get menu/Safari instructions.
The service worker is network-only, has no CacheStorage, bypasses cross-origin
API requests and all writes, and requests same-origin GETs with `no-store`.
Existing application data synchronization is unchanged; installation adds no
customer-data cache. Opening the installed app checks the latest page and
worker. A page already open does not instantly replace its running code.

## Verification

Run `node tests/pages-installation.cjs` and the relevant startup/financial UI
checks. Verify root, manifest, both PNG icons and service worker on Pages, and
that SQL/private paths return 404. Confirm both live releases and the Pages
deployment commit. Authenticated screens require signing in at the new origin;
real financial writes need an approved test account/workflow.

## Startup performance

Cold history downloads use four disjoint UUID ranges per ledger and a global
four-request limit. Range boundaries are inclusive below/exclusive above, with
keyset pagination within each range. All partitions must succeed before a ledger
is accepted. Existing delta-cache synchronization remains in place for later
visits. No data is skipped, no financial totals are fabricated, and no SQL or
business records are changed by this optimization.

Independent operational tables load after the core portfolio alongside the
histories. Completed savings can be displayed on the admin dashboard before
repayments finish, but transaction actions retain the full verification guard.
This reduces avoidable waiting; it does not make a cold transfer instant or
reduce the total history bytes transferred on a first visit.
