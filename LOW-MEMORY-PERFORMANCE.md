# Wamama performance work: compatible transport stage

Status: tested locally; owner confirmed compact SQL installed with signed-in access allowed and signed-out access denied, then approved production publication. Branch `perf/compact-ledger-sync`. No financial rows were changed by this work. The request to skip sign-in was followed; authenticated live measurements remain unavailable. Deployment verification is recorded in the task output report after publication.

## Measurements

| Check | Before | After | Evidence / limitation |
|---|---|---|---|
| Invented 2,000-row repayment payload, uncompressed | 454,000 bytes | 246,125 bytes | `tests/compact-ledger-sync.cjs`; 46% smaller; not measured production traffic |
| Invented 5,003-row ledger transport | Six sequential 1,000-row pages, before UUID partition overhead | Three 2,000-row pages | Transport test; not complete login request count |
| Local cache reading at startup | Large tables read for hydration and again for sync | Hydrated arrays reused; reads sequential | `tests/low-memory-cache.cjs` |
| Tab frame | Rebuilt on each navigation | Preserved on navigation | `tests/lightweight-navigation.cjs` |
| First sign-in, reopening, slowest tab, save, sign-out/sign-in, device memory | NOT VERIFIED | NOT VERIFIED | No live session; user asked to proceed without sign-in |
| Monthly egress under 2.5 GB | NOT VERIFIED | NOT VERIFIED | Requires representative all-device workload and production usage checks |

The earlier audit model estimated 83.7 MB uncompressed and 196 requests for a cold load using planner counts and estimated row widths. It is not a browser measurement. Model timings are not physical-phone timings. No 4-second startup or 2-GB-phone certification is claimed.

## Figures and safety checks

The compact transport changes serialization only. Source column order is sent with each page; all source fields and full history are retained, including old pending items. Financial formulas are unchanged. Tests compare decoded rows to the original fixture, compare loan metrics, and exercise multi-page SQL over 4,001 rows per ledger. PostgreSQL tests preserve totals, enforce existing RLS plus active-user/business checks, refuse anonymous/inactive/unprovisioned callers, and prove repeated installation does not rewrite ledger data.

Deletion version counters contain only business/table/revision. A hard deletion invalidates the corresponding cached ledger and forces a verified full load. These counters do not expose deleted member identities. They cover savings, repayments and deposits; this is not the requested all-table tombstone design.

A failed/denied/malformed/interrupted ledger transfer returns an error, never a successful partial ledger. A missing function falls back to the current loader until SQL is installed. Server-issued cursors use a 30-second overlap; pending-only refreshes preserve complete-history cursors and deletion versions. Navigation retains permission and subscription checks.

Sixteen relevant local checks passed: compact-ledger-sync, compact-ledger-sync-sql, lightweight-navigation, low-memory-cache, financial-consistency, financial-snapshot-sql, financial-operation-idempotency-sql, startup-and-export-loading, parallel-history-loading, server-first-dashboard, snapshot-egress, realtime-snapshot-egress, officer-book-activity-sql, registration-session-security, pages-installation, financial-page-performance. PGlite uses invented local records; no live test entries were created. `git diff --check` passed.

## Files

- `index.html`: optional compact ledger transport, bounded pages, server cursors, cache reuse, navigation frame preservation, staged release version.
- `wamama-compact-ledger-sync.sql`: additive read-only RPC, deletion invalidation counters/triggers, indexes and restricted grants. Does not alter financial rows.
- `_headers`, `vercel.json`, `sw.js`: permit normal HTTP caching only for the public versioned Supabase SDK; pages/configuration still check the network and no service-worker cache stores customer/API responses.
- `release.json`: staged release identifier `20261231-compact-ledger-sync`.
- New transport, SQL, navigation and cache tests; existing financial-cursor and packaging tests extended to cover the new behavior.

## Owner confirmation

The owner returned `Compact ledger transport installed; financial rows unchanged,true,false` and authorized publication. No additional SQL is needed for this compatible release. The separate experimental windowed-loader files were kept outside the deployment because browser integration is unfinished.

The release also limits savings/repayment tables to 50 displayed rows per page while retaining full filtered totals, and defers background redraws while any input, textarea, select or editable field has focus. The realtime regression test verifies redraw resumes after focus leaves the field.

## Remaining work and rollout limits

This is a compatible transport stage, not completion of the entire attached redesign. It still loads full ledgers into memory. Unified `app_load`, authoritative per-member summaries replacing all-history browser readers, 35-day windows with explicit historical paging, encrypted cache/key lifecycle, pulse-only synchronization, all-screen pagination and full expected-capacity weekly tests are not implemented. They must not be represented as complete or as verified low-memory-phone operation.

No request was made for new sign-in access. Live financial reference figures, live callbacks, real device memory, all-tab mobile behavior and two-device synchronization remain NOT VERIFIED. Existing code tests are not evidence of live performance.

Rollback before publication: keep current production deployment; no action is needed. If this branch is published later, redeploy the preceding release `c8952c1`; the new additive SQL can remain, and the old loader does not call it. Do not remove installed triggers/functions while clients are using them without a separately reviewed rollback.

After an eventual approved release, compare Usage > Egress after 24 hours and 7 days against comparable activity. A reduction is expected only for requests actually using the compact endpoint. The fixture's 46% payload reduction is not a forecast of the whole app or a guarantee of the monthly target.

## Required checklist (attachment sections 3–7)

- **3.1 NOT VERIFIED / incomplete:** Static page/query inventory exists; exhaustive live per-screen request traces unavailable.
- **3.2 NOT VERIFIED / incomplete:** Static listeners/timers/subscriptions listed in inspection.md; runtime behavior not observed.
- **3.3 NOT VERIFIED / incomplete:** Static faults identified; not every suspected index/query cost has a production plan.
- **3.4 NOT VERIFIED / incomplete:** Synthetic network model only; user waived sign-in, actual baseline unavailable.
- **3.5 NOT VERIFIED / incomplete:** No authenticated production reference totals or ten-account sample captured.
- **3.6 DONE:** Ranked static findings recorded in outputs/low-memory-audit/inspection.md; live baseline limits disclosed.
- **4.1 NOT VERIFIED / incomplete:** Existing updated_at columns/triggers audited; no all-callback mutation verification.
- **4.2 NOT VERIFIED / incomplete:** Only three ledger deletion counters implemented; all-table scoped tombstones not implemented.
- **4.3 NOT VERIFIED / incomplete:** Per-ledger invoker RPC implemented; unified app_load is not implemented.
- **4.4 NOT VERIFIED / incomplete:** Full history retained for correctness; 35-day window/historical read API not implemented.
- **4.5 NOT VERIFIED / incomplete:** Existing full-history calculations preserved; per-member authoritative replacement is not implemented.
- **4.6 NOT VERIFIED / incomplete:** Column-array serialization tested; unused/empty field removal is not implemented.
- **4.7 NOT VERIFIED / incomplete:** No new save-and-sync wrapper; existing write permissions/workflow preserved.
- **4.8 NOT VERIFIED / incomplete:** Existing financial retry guards passed; exhaustive every-form retry audit not completed.
- **4.9 NOT VERIFIED / incomplete:** No pulse table/subscription introduced; current publication audit was empty.
- **4.10 NOT VERIFIED / incomplete:** Existing snapshot fingerprint regressions passed; unified loader fingerprint absent.
- **4.11 NOT VERIFIED / incomplete:** Three sync indexes added; production EXPLAIN before/after not available.
- **4.12 NOT VERIFIED / incomplete:** New table RLS/grants and function invoker/active checks pass local tests; broader policy permissiveness not audited.
- **5.1 NOT VERIFIED / incomplete:** Existing shared state retained; unified app_load store not implemented.
- **5.2 NOT VERIFIED / incomplete:** Tab navigation preserves frame in local test; other refresh paths still rebuild it.
- **5.3 NOT VERIFIED / incomplete:** Existing scoped financial indexes retained; reusable cross-tab indexes not introduced.
- **5.4 NOT VERIFIED / incomplete:** Not all screens have 25–50-row paging.
- **5.5 NOT VERIFIED / incomplete:** Global 130-ms search debounce not implemented.
- **5.6 NOT VERIFIED / incomplete:** Three ledgers use server cursors, overlap and deletion invalidation; other tables retain existing sync.
- **5.7 NOT VERIFIED / incomplete:** Existing save paths not comprehensively converted to returned delta merges.
- **5.8 NOT VERIFIED / incomplete:** Three-ledger deltas implemented; other refresh requests remain.
- **5.9 NOT VERIFIED / incomplete:** Pulse-only/background synchronization not implemented.
- **5.10 NOT VERIFIED / incomplete:** Existing polling/focus behavior retained.
- **5.11 NOT VERIFIED / incomplete:** No comprehensive typing/redraw test completed.
- **5.12 NOT VERIFIED / incomplete:** Encrypted cache/key lifecycle not implemented; existing cache retained.
- **5.13 NOT VERIFIED / incomplete:** Existing hydration retained and clones reduced; live/offline behavior not exercised.
- **5.14 NOT VERIFIED / incomplete:** New transport/cache account-switch tests pass; exhaustive all-request validation not completed.
- **5.15 NOT VERIFIED / incomplete:** No new historical-window UI; full ledgers remain required.
- **5.16 DONE:** Existing lazy Excel/PDF loading retained; startup-and-export-loading.cjs passed.
- **5.17 NOT VERIFIED / incomplete:** Public versioned SDK cache configured and packaging tested; live response headers unverified.
- **5.18 NOT VERIFIED / incomplete:** No media storage migration; comprehensive media audit not completed.
- **5.19 NOT VERIFIED / incomplete:** Legacy fallback remains intentionally necessary before SQL installation.
- **6.1 NOT VERIFIED / incomplete:** Local fixture parity passed; live reference totals unavailable.
- **6.2 NOT VERIFIED / incomplete:** Local ledger edits/deletion sync equals fixture source; not full multi-table equality.
- **6.3 NOT VERIFIED / incomplete:** Old pending/full history retained and tested; windowed architecture absent.
- **6.4 NOT VERIFIED / incomplete:** Local tests only; no real second-device exercise.
- **6.5 NOT VERIFIED / incomplete:** Existing retry tests pass; concurrent whole-app sync not simulated end-to-end.
- **6.6 NOT VERIFIED / incomplete:** Local tenant/inactive/anonymous RLS tests pass; full officer application scope not newly tested live.
- **6.7 NOT VERIFIED / incomplete:** Existing snapshot assignment tests pass; real device reassignment not observed.
- **6.8 NOT VERIFIED / incomplete:** New RPC refuses inactive callers; cache-key lifecycle not implemented.
- **6.9 NOT VERIFIED / incomplete:** Account-switch cancellation tested; encrypted-cache isolation not implemented.
- **6.10 NOT VERIFIED / incomplete:** Existing lost-response/idempotency tests pass; no real bad-network save.
- **6.11 NOT VERIFIED / incomplete:** Physical offline reopening not tested.
- **6.12 NOT VERIFIED / incomplete:** No authenticated all-screen desktop/mobile walkthrough.
- **6.13 NOT VERIFIED / incomplete:** Existing export loading tests pass; no full custom-date/printing UI walkthrough.
- **6.14 NOT VERIFIED / incomplete:** No physical-device baseline/after memory and timings.
- **6.15 NOT VERIFIED / incomplete:** No representative all-staff weekly simulation.
- **6.16 NOT VERIFIED / incomplete:** Fixture uncompressed sizes measured; full monthly projection unavailable.
- **6.17 NOT VERIFIED / incomplete:** Catalog database size known; temporal growth series unavailable.
- **7.1 NOT VERIFIED / incomplete:** Owner must confirm backup before live SQL.
- **7.2 DONE:** Additive SQL and explicit project/backup/verification instructions provided; execution remains owner action.
- **7.3 NOT VERIFIED / incomplete:** Additive compatibility locally tested; live post-install check awaits owner execution.
- **7.4 DONE:** Changes isolated on a local branch; production publication withheld.
- **7.5 NOT VERIFIED / incomplete:** Not published; live release/roles/two-device checks unavailable.
- **7.6 NOT VERIFIED / incomplete:** No Realtime cutover SQL supplied; new pulse system is not live.
- **7.7 NOT VERIFIED / incomplete:** Rollback procedure documented; not executed on production.
- **7.8 NOT VERIFIED / incomplete:** Usage checks advised; no unsupported whole-app savings estimate provided.
