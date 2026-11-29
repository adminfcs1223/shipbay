# Nexus put-away bridge (development preview practice; live path paused)

## What runs where
| Piece | File | Status |
|---|---|---|
| v1 placement contract (assign / move / release, Idempotency-Key, reply classes) | `src/lib/nexus/bridge/contract.ts` | pure, tested |
| Journal engine (write-ahead, dedupe, serialise, reconcile, recover; async store; `beforeSend` gate before every send/replay; optional `authorize` + pallet/hold checks inside every intent/send/replay transaction, audited at settle) | `src/lib/nexus/bridge/journal.ts` | pure, tested on memory, SQLite and (staging service) PostgreSQL stores |
| Durable store (reference) | `src/lib/nexus/bridge/sql-store.ts` | verified on a real SQLite file (multi-process, restart, crash). No hosted table. |
| Staging movement service (handler + PostgreSQL journal + runbook) | `staging/nexus-movement/` | **source + offline tests only**: throwaway local PostgreSQL + simulated Nexus; not provisioned, deployed or applied; outside the Hub's import graph and deploy/migration paths — see its RUNBOOK.md |
| Preview store | `src/lib/nexus/bridge/memory-store.ts` | per-process memory — **not durable**, lost on preview restart; labelled on screen |
| HTTP adapter (fixed base, fixed routes, injected key + transport, redirects refused) | `src/lib/nexus/bridge/placement.server.ts` | wired only to the practice simulator |
| Simulated Nexus (decides like `nexus.place`) | `src/lib/nexus/bridge/simulator.ts` | practice + tests only |
| Live entry point `nexusPlace` → `placeOnNexus` | `src/lib/nexus/{nexus.functions,read.server}.ts` | **hard paused** after the access check: no key read, no request, no env toggle |
| Practice entry point `nexusBridgePractice` | `src/lib/nexus/bridge/practice.functions.ts` | dev build only (`import.meta.env.DEV`); published build refuses |
| UI | `src/components/nexus/bridge-practice.tsx` in staff `/floor?tab=map` (Put away) and owner `/warehouse` (Map & Put-Away) | per-tab switch, off by default, hidden in published build |

Contract source: github.com/adminfcs1223/nexus, branch `nexus-neutral` @ `b4d30534` (`neutral/API.md`, `neutral/001_core.sql`, `neutral/service/handler.mjs`).

## Rules the engine enforces
1. Intent journaled (exact body + key) in a transaction **before** any request; one open request per pallet; capacity-1 spots locked.
2. Duplicate business intent (same pallet/action/from/to, any session) attaches to the open request — never a second send.
3. Nexus's answer decides: applied / refused / not applied. Timeouts, dropped replies, 503 and unreadable answers = **unknown** (`in_doubt`).
4. Unknown work is re-sent (same bytes, same key) only when Nexus's own occupancy + move history make it safe; otherwise `needs_review`. Empty or failed reads prove nothing; nothing is compensated.
5. Release needs: person confirmed physical removal, the screen's source is current, and no units reserved for orders on that pallet.
6. Placement never calls a quantity, receipt, reservation or legacy pallet function (source-guard test).

## Before real use (not done)
- A draft-only Nexus credential with move scope, and Nexus occupancy baseline (`moves_enabled`).
- A hosted durable journal: built as the isolated staging service (`staging/nexus-movement/`), waiting on the RUNBOOK gates (Nexus move-scope key, dedicated staging project, owner approvals).
- Seeding the pallet projection from verified Nexus occupancy; mapping real pallet codes; reading real reservation holds.

## Tests
`bun test src/lib/nexus/bridge/` (contract, engine on memory + SQLite, multi-process/restart, practice, guards).
`bun test staging/nexus-movement` (staging handler on a throwaway PostgreSQL: acknowledgement-failure recovery, access/issuer/floor/map refusals, concurrency, isolation). Type-check: `tsgo -p staging/nexus-movement/tsconfig.json --noEmit`.
Connected-preview walkthrough (owner session, practice only, writes blocked): `python3 db/test-harness/preview_nexus_bridge_practice.py`.
