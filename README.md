# beaconsafe

[![CI](https://github.com/Square-4/beaconsafe/actions/workflows/ci.yml/badge.svg)](https://github.com/Square-4/beaconsafe/actions/workflows/ci.yml)

**Test an upgrade on one Stellar contract before it reaches all of them. Undo it in one transaction.**

Say you run 200 vaults, one per customer, and they all share the same code. You ship an update with a bug in it. Every vault gets it at once, and there's no quick way back.

beaconsafe sits in front of the upgrade:

1. **One contract gets it first** (the *canary*). The rest stay on the old version (*stable*).
2. **Then there's a waiting period.** The contract enforces it, so nobody can skip it, including the admin.
3. **If it looks good, one transaction updates the rest.** Balances stay where they are.
4. **If it turns out bad later, one transaction puts everyone back** on the previous version.

During the wait, a second key that stays offline can cancel the release and lock everything, even if the admin key has been stolen.

![A bad release with a 95% fee reaches one vault, the other three stay on the good version](docs/screenshots/02-canary-isolated-red.png)

**Try it in your browser, no wallet needed: https://square-4.github.io/beaconsafe/**

It puts a controller and four vaults of your own on Testnet in under a minute. Then you release a bad update, stop it, release a good one, and undo that too. The keys are made in the tab. Below that you see our published vaults, view only.

## For judges

Two quick ways to check that it works:

- **In the browser, no install:** open the [live page](https://square-4.github.io/beaconsafe/), press **Get my own vaults** and go through the eight steps. Each one links to its transaction or names the contract error that refused it. After that you can press everything yourself and try to break it.
- **On your machine:** the [full demo](#how-to-run) puts a new fleet on Testnet and takes about five minutes. A bad release reaches one vault and is vetoed, a good one reaches all four, and one transaction rolls everything back. It stops if any step ends differently than it should.

Where to look for each part of the score:

| | |
|---|---|
| **Working product** | [A whole run on Testnet](#testnet-deployment-protocol-30) with its transactions, including the steps the contract refused |
| **Innovation** | [How it works](#how-it-works): a test lane and a waiting period on top of CAP-85, with a post-quantum key that can stop a release |
| **Market fit** | [Who it's for](#who-its-for), and what goes wrong without it in [The problem](#the-problem) |
| **Code quality** | [Which test covers which threat](#security-model), and [what it doesn't do](#limits-honest-notes) |

## How to run

**The full demo, on your own fleet.** Needs Node.js 22.12 or newer and nothing else: the built contracts are in `deployments/wasm`, and new Testnet keys are funded from Friendbot.

```bash
git clone https://github.com/Square-4/beaconsafe && cd beaconsafe
npm install --prefix cli
npm run deploy
npm run demo:cli
```

`deploy` puts a controller and four vaults on Testnet. `demo:cli` then stages a bad release on the canary, vetoes it, shows that the admin key can't undo the veto, promotes a good release after the timelock, and rolls every vault back in one transaction. It takes about five minutes and stops with an error if any step ends differently than it should. Keys go to `.secrets/` (gitignored), and `deployments/testnet.json` now describes your fleet (`git checkout deployments` brings ours back).

**The page:**

```bash
npm install --prefix web
npm run demo
```

Then open `http://127.0.0.1:5173`. After `npm run deploy` it controls that fleet. Without it, it's the same page as the live one.

```bash
npm run build --prefix web
npm run test:page            # clicks through all eight steps in a real browser, on Testnet (needs Edge or Chrome)
```

**The contracts.** Needs Rust with the `wasm32v1-none` target and `stellar-cli` 30.x. The first build compiles the Soroban host and can take several minutes.

```bash
stellar contract build
cargo test --workspace
node scripts/copy-wasm.mjs   # only if you changed a contract: `deploy` uses the copies in deployments/wasm
```

## The problem

CAP-85 (`ContractExecutable::ExternalRef`) lets many contracts run one shared WASM hash that an owner controls. Change that one reference and **every** contract that follows it runs the new code on its next call.

That makes upgrades easy, and it makes mistakes just as easy to spread:

- **One bad release breaks every contract at once.** There is no "try it on one contract first".
- **One stolen admin key can push malicious code to all of them.**
- **There's no built-in way back.** Undoing a release means knowing the previous hash and setting it again under pressure.

## Who it's for

Teams that deploy **many instances of the same contract** and want to use CAP-85 to upgrade them together:

| You run... | Example | What beaconsafe gives you |
| --- | --- | --- |
| A **vault / strategy factory** | one vault contract per strategy or per user | test a new vault version on one canary vault holding real balances before every vault gets it |
| A **smart-account factory** | one account contract per user | an account-logic bug can't brick every user's wallet at once; one-tx rollback if it does |
| A **launchpad or pool factory** | one token / pool contract per launch | a timelock that holders can watch before code changes under them |
| **Per-user escrow, payroll or subscription contracts** | one contract per customer | upgrades stop being an all-or-nothing bet |

**How you adopt it:** deploy `beaconsafe` and make it the `ExternalRef` owner of your fleet, instead of a plain admin account. Your follower contracts don't change. Each one is deployed onto either the `canary` or the `stable` tag, and beaconsafe owns those two tags.

**Why a post-quantum guardian:** the guardian key may sit offline for years, with its public half on chain the whole time. If quantum computers can one day forge today's signatures, a key like that is an easy target. ML-DSA-44 (FIPS 204) is designed to hold up against them, and since CAP-87 Soroban can verify it on chain. The Ed25519 admin does the day-to-day work, and the guardian can veto any release before it is promoted.

## How it works

`beaconsafe` owns two CAP-85 tags:

- `canary`: gets each proposed WASM hash first.
- `stable`: stays on the current release until the timelock passes without a veto.

| Step | Entry point | What happens |
| --- | --- | --- |
| Stage | `propose_canary_upgrade` | Only `canary` vaults switch. `stable` vaults are untouched. One proposal at a time. |
| Veto (PQ) | `veto_canary_pq` | Anyone can relay a guardian ML-DSA-44 signature. It reverts `canary`, pauses, and sets `pq_locked` so the Ed25519 admin can't unpause or promote. |
| Abort (admin) | `admin_rollback_canary` | Normal "this release isn't ready": reverts `canary` only, no pause. |
| Promote | `promote_to_stable` | After the timelock, every `stable` vault switches in one transaction. Balances stay. The previous hash is pinned. |
| Roll back | `emergency_rollback_stable` | Both lanes go back to the pinned previous release in one transaction. Any staged proposal is cancelled. |
| Unpause | `unpause_admin` / `unpause_pq` | Admin can unpause unless `pq_locked`; only the PQ guardian clears a PQ lock. |

The guardian signs `"BSV1" || action || controller_id || proposal_id || nonce || target_wasm` with domain context `beaconsafe-pq-guardian-v1`, so a signature can't be replayed on another controller, for another action, or twice (nonce).

## Security model

| Threat | What stops it | Test |
| --- | --- | --- |
| Buggy release reaches every contract | Canary lane + timelock + one-tx rollback | `full_canary_isolation_pq_veto_timelock_promote_and_rollback`, `timelock_boundary_is_exact` |
| Stolen Ed25519 admin key | PQ veto sets `pq_locked`; admin can't unpause or promote | `full_canary_isolation_pq_veto_timelock_promote_and_rollback` (step 3) |
| Someone other than the admin calls admin functions | `Unauthorized` on every admin entry point, plus `require_auth` | `non_admin_is_rejected_on_every_admin_entrypoint`, `admin_signature_is_actually_required` |
| Forged or misused guardian signature | ML-DSA-44 verify over a domain-separated, contract-bound message | `veto_signed_by_a_different_key_traps`, `veto_signed_for_another_controller_traps`, `unpause_signature_cannot_be_replayed_as_a_veto`, `forged_pq_signature_with_wrong_context_traps` |
| Replayed guardian signature | Strict nonce | `veto_rejects_wrong_nonce_before_verifying`, `full_canary_isolation_pq_veto_timelock_promote_and_rollback` (step 4) |
| A cancelled release promoted later | Only the active proposal can be promoted/vetoed/aborted; emergency rollback cancels it | `staged_proposal_is_cancelled_by_emergency_rollback`, `admin_abort_reverts_canary_without_pausing_or_touching_stable` |
| Misconfiguration | Delay bounds, same-hash and one-proposal-at-a-time checks | `constructor_rejects_delay_*`, `proposal_guards_same_hash_and_one_at_a_time` |

16 tests in `contracts/beaconsafe/src/test.rs`, run on every push by [CI](.github/workflows/ci.yml) together with `clippy -D warnings`, `rustfmt`, a TypeScript typecheck and the web build.

## Verify it in 5 minutes

1. Open the [live page](https://square-4.github.io/beaconsafe/), press **Get my own vaults** and go through the eight steps on your own fleet.
2. Click any transaction hash below to see our published run on stellar.expert.
3. Run the full demo on a fleet of your own, or the tests (see [How to run](#how-to-run)): they replay the whole lifecycle against the real vault WASMs, including a real ML-DSA-44 signature.

## Screenshots

The one at the top shows buggy v2 staged on `canary` only (95.00% fee, health check failed), while the three `stable` vaults stay on the current release (0.15%).

After the ML-DSA-44 guardian veto: `canary` is reverted, the controller is paused and `pq_locked`, so the Ed25519 admin cannot unpause:

![PQ lock active after veto](docs/screenshots/03-pq-locked.png)

All four vaults on healthy v2 after a timelocked one-tx promotion. Proposal #3 shows `Aborted`: it was cancelled by the emergency rollback and can never be promoted:

![All four vaults running v2-healthy](docs/screenshots/01-fleet-healthy-v2.png)

## Testnet deployment (protocol 30)

Deployed 2026-12-21 from this repo's current code. Addresses and tx hashes are in `deployments/testnet.json` and `deployments/demo-run.json`.

| Contract | Address | Lane |
| --- | --- | --- |
| `beaconsafe` | [`CBD4JOG5TN3WL4MHKK52AZMKEK2XVXR6OFDJHOLGUNBBT6DVHPOYCOYP`](https://stellar.expert/explorer/testnet/contract/CBD4JOG5TN3WL4MHKK52AZMKEK2XVXR6OFDJHOLGUNBBT6DVHPOYCOYP) | controller |
| `canary-01` | [`CAU22LIMQ246D6SR7AKAWJ6LFYSD4QX2Y3XWB7JTOXX4QVLDW3GEF7S5`](https://stellar.expert/explorer/testnet/contract/CAU22LIMQ246D6SR7AKAWJ6LFYSD4QX2Y3XWB7JTOXX4QVLDW3GEF7S5) | `canary` |
| `prod-alpha` | [`CA4SIAGL6D277Q656BPR6WN4OSGNPSV646KR2CYD5LI5BYICRSMBIY2A`](https://stellar.expert/explorer/testnet/contract/CA4SIAGL6D277Q656BPR6WN4OSGNPSV646KR2CYD5LI5BYICRSMBIY2A) | `stable` |
| `prod-beta` | [`CDTTHCUWF5P7EZJHZET6FYXXWTVK5SRJP47K3ONO3FXDIEZPQFAB6H6B`](https://stellar.expert/explorer/testnet/contract/CDTTHCUWF5P7EZJHZET6FYXXWTVK5SRJP47K3ONO3FXDIEZPQFAB6H6B) | `stable` |
| `prod-gamma` | [`CCIMNLZWJMJ7VKXZ6F3Q2EEIYPBH4L3PXJZ3Q7MNH4SRXNXRCXGI72QN`](https://stellar.expert/explorer/testnet/contract/CCIMNLZWJMJ7VKXZ6F3Q2EEIYPBH4L3PXJZ3Q7MNH4SRXNXRCXGI72QN) | `stable` |

Uploaded WASM hashes:

- `beaconsafe.wasm`: `8657127fd49a2890554427ce67f0297e884917c310c2dfeeecc9cae7c480b923`
- `vault_v1.wasm` (0.25% withdraw fee): `7451c0d97633816d02f9f8a5fc27eb5f9abb0d57543b1ac54c879546b226d796`
- `vault_v2_healthy.wasm` (0.15% withdraw fee): `80488890cdf7a01c850fe5a700316c412c7e7b22788b1857e8f1783142c473db`
- `vault_v2_buggy.wasm` (95.00% withdraw fee, `health_check() == false`): `380bf4ebf6989c8149dfdada223259daf1fd0f27c4a323949d3b317d67820640`

Lifecycle run on this deployment (`npm run demo:cli`, then the `cli` commands `propose-buggy`, `rollback-stable`, `unpause-admin`, `promote`, `propose-healthy`, `promote`):

- Stage `v2-buggy` on `canary` only (ledger 6370026): [`342b70296bab072f83588858fb05136719d01b5fd9fbded1866ea98fcd3eabde`](https://stellar.expert/explorer/testnet/tx/342b70296bab072f83588858fb05136719d01b5fd9fbded1866ea98fcd3eabde)
- ML-DSA-44 guardian veto reverts `canary` and sets `pq_locked` (ledger 6370028): [`fdb49ae415f17938c6b991fed4b049e226d0de6ac69be36eef8a66bff4ddd841`](https://stellar.expert/explorer/testnet/tx/fdb49ae415f17938c6b991fed4b049e226d0de6ac69be36eef8a66bff4ddd841)
- Ed25519 `unpause_admin` rejected while `pq_locked`: `Error(Contract, #3)` `PqLockActive`
- ML-DSA-44 guardian unpause (next nonce) (ledger 6370030): [`aff9cc6155e16fe98281ce432be7de430c3334b4d88651416ffffa689d9ced4d`](https://stellar.expert/explorer/testnet/tx/aff9cc6155e16fe98281ce432be7de430c3334b4d88651416ffffa689d9ced4d)
- Stage `v2-healthy` on `canary` (ledger 6370031): [`1669ee74e604eafa7d7402107fcca12ab5e5a07de9b89e64ed9a7c842a1cc9ad`](https://stellar.expert/explorer/testnet/tx/1669ee74e604eafa7d7402107fcca12ab5e5a07de9b89e64ed9a7c842a1cc9ad)
- Early `promote_to_stable` rejected: `Error(Contract, #7)` `TimelockActive`
- Promote to all `stable` vaults in one tx (ledger 6370039): [`c00f7e63928219e2fdc9670e52afca23e03dbeeff0e54d17a4ced9c79a304cda`](https://stellar.expert/explorer/testnet/tx/c00f7e63928219e2fdc9670e52afca23e03dbeeff0e54d17a4ced9c79a304cda)
- Stage `v2-buggy` on `canary` again (ledger 6370048): [`3fe62ae29a09da1a45df56913be9904983a1b794d608f317263182f0ac10de5c`](https://stellar.expert/explorer/testnet/tx/3fe62ae29a09da1a45df56913be9904983a1b794d608f317263182f0ac10de5c)
- Emergency rollback of both lanes in one tx (also cancels the staged proposal) (ledger 6370051): [`d955b64242701c74ec17ec2b0e296357976e4a83b2d69be262dedfcd32f44faf`](https://stellar.expert/explorer/testnet/tx/d955b64242701c74ec17ec2b0e296357976e4a83b2d69be262dedfcd32f44faf)
- Admin unpause after the rollback (ledger 6370054): [`c3d94df4c73d110d30fc0aadebf9a39b8831a7eccb52b247acbd70fba2dc48bc`](https://stellar.expert/explorer/testnet/tx/c3d94df4c73d110d30fc0aadebf9a39b8831a7eccb52b247acbd70fba2dc48bc)
- Promoting the proposal cancelled by the rollback, after unpause and timelock, is rejected: `Error(Contract, #5)` `InvalidProposalStatus`: the cancelled release can't be promoted
- Stage `v2-healthy` on `canary` again (ledger 6370064): [`103f1a363dca994441a49f4fa3b5447a1dff60b577159f7f794317f819a808e5`](https://stellar.expert/explorer/testnet/tx/103f1a363dca994441a49f4fa3b5447a1dff60b577159f7f794317f819a808e5)
- Promote to all `stable` vaults again (fleet left on healthy v2) (ledger 6370073): [`59ec6d364ecdd74c97455b4b81a3f6785220b25b67be039dd73b9ceb5c07f2c0`](https://stellar.expert/explorer/testnet/tx/59ec6d364ecdd74c97455b4b81a3f6785220b25b67be039dd73b9ceb5c07f2c0)

## Layout

- `contracts/beaconsafe`: controller contract (`soroban-sdk 30.1.0`) and tests (`src/test.rs`, using `ml-dsa 0.1.3`)
- `contracts/vault-v1`, `vault-v2-healthy`, `vault-v2-buggy`: minimal vault contracts storing per-user balances and fee parameters
- `cli`: TypeScript scripts (`@stellar/stellar-sdk 17.5.0`, `@noble/post-quantum 0.8.0`) and a localhost-only API (`127.0.0.1:4177`)
- `web`: the page (React + Vite). `src/own.ts` opens and runs a visitor's own fleet in the browser, `src/TryIt.tsx` has the eight steps. It signs guardian messages with the CLI's `pq.ts`
- `deployments`: public Testnet manifest and run log
- `scripts/page-test.mjs`: clicks through the page in a real browser, on Testnet
- `scripts/keys.cjs`, `scripts/extend.cjs`: show and extend the Testnet entries' time-to-live so the demo stays up

## Limits (honest notes)

- The demo vaults track integer balances in contract storage and do not move real SAC tokens. Their depositor counter counts someone who empties a balance and comes back as a new depositor.
- `MIN_DELAY_FLOOR_SECS` is `10` and the Testnet controller uses `25` seconds so the timelock can be demoed; real deployments should use a day or more.
- Admin is a single Ed25519 address and the guardian is a single ML-DSA-44 key. For real funds, put the admin behind a multisig/DAO contract and keep the guardian key offline or in a KMS. M-of-N guardians are the next step.
- The canary signal is a manual `health_check`; an automated invariant watcher that vetoes on its own is not built yet.
- Unaudited hackathon code for Testnet use.

## License

MIT

