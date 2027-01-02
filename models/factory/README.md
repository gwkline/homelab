# Personal Model Factory

This workspace contains the private training and evaluation contract for `gavin-voice`, `email-classifier`, and `gavin-review`. Its defaults do not contact any mail service, registry, database, or worker.

- **Specs and rollout:** `taskSpecs` declares data sources, labeling, hardware, frozen holdouts and rolling thresholds. Supply scored holdouts and reconciled samples to `advanceRollout`; the first artifact has no incumbent, while subsequent candidates compare against their promoted parent on matching recent subjects. Gate thresholds apply to confidence lower bounds, not point estimates. The Postgres artifact store records private namespace, immutable lineage and stage; persist each approved transition with `saveTransition` and retry evaluation if the compare-and-set reports a conflict. Holdout locations identify private inputs; they do not provision datasets or upload weights.
- **Outcome flywheel:** Apply `migrations/001_model_factory_outcomes.sql` to an authorized Postgres database, then provide `PostgresOutcomeStore` with the repo's `@homelab/pg` layer. `ingestTriageLog` accepts the scored JSONL from email-triage; provide an `InboxHistory` adapter and call `reconcileTriage` periodically over the desired prediction lookback. The adapter must reconstruct history as of each prediction's deadline and return no observation when history is incomplete. Automated/unknown archives do not become training labels. Older scored logs lack many respond probabilities; threshold reports count missing scores rather than treating them as zero. Start a new data backfill if changing the outcome horizon for already persisted outcomes. `exportDpo` reads edited drafts and returns private JSONL; never log or publish those pairs.

Rollout counts only reconciled outcomes linked to the candidate artifact and exposed during the current stage. Imported historical triage logs without artifact IDs remain usable for drift reporting, not rollout.

Offline tests: `npx vitest run --project @homelab/model-factory`.

## Offline eval instruments

These commands read and write private files under `$EMAIL_CLASSIFIER_HOME`, `$GAVIN_VOICE_LOCAL`, or `$GAVIN_REVIEW_LOCAL`. They do not train, serve, or deploy. Promotion bars live in [../GOALS.md](../GOALS.md). Factory rollout gates stay on live reconciled outcomes.

### Gate v2 (email-classifier)

Builds a new gate beside `data/gate_ids.json`. Never rewrites the v1 file. Splits by thread, drops any thread that touches v1 or the training set, records each row's date and era, and flags auto-clear rows that match a pluggable filter-sender list. Classes come from `classifier-classes.json`. Reply is taken from observed replies. Other rows stay pending until the hand-label CLI confirms a suggestion. Unsubscribe suggestions use List-Unsubscribe plus no engagement across N messages from that sender. The primary gate is a random sample of about 300 recent post-filter emails (`--sample-size`). If unused threads cannot supply that sample, the builder writes `data/train_excluding_gate_v2.jsonl` and leaves the original train file untouched. `reply-slice` writes a separate historical reply-heavy slice for reply recall.

```sh
export EMAIL_CLASSIFIER_HOME=~/git-dev/email-classifier-local
node --experimental-strip-types models/factory/src/gate-v2-cli.ts build \
  --home "$EMAIL_CLASSIFIER_HOME" \
  --labeled "$EMAIL_CLASSIFIER_HOME/data/labeled_v3.jsonl" \
  --v1-gate "$EMAIL_CLASSIFIER_HOME/data/gate_ids.json" \
  --train "$EMAIL_CLASSIFIER_HOME/data/labeled_v3_train.jsonl" \
  --filters "$EMAIL_CLASSIFIER_HOME/data/filter_senders.json"
```

`--filters` is JSON `{"senders":["noreply@example.test"],"patterns":["list-unsubscribe"]}`. Labeled rows may carry `filter_handled: true` for mail a Gmail filter would already have handled. `--exclude-filter-handled` drops those threads from the scored gate; otherwise they stay flagged and are reported separately. Headline auto-clear uses only the post-filter inbox stream. Confirm pending rows on the Mac:

```sh
node --experimental-strip-types models/factory/src/hand-label-cli.ts \
  --home "$EMAIL_CLASSIFIER_HOME" \
  --labeled "$EMAIL_CLASSIFIER_HOME/data/labeled_v3.jsonl" \
  --ids "$EMAIL_CLASSIFIER_HOME/data/label_ids.json" \
  --seed 1
```

`--ids` is a JSON array or JSONL of message ids. The tool walks that list in seeded random order. Each email shows sender, subject, and snippet. Keys: `r` reply, `w` wait_for_gavin, `a` archive, `u` unsubscribe. Enter does not accept a label. `--no-suggestions` hides the suggested class. Each accepted key is appended and fsynced to `$EMAIL_CLASSIFIER_HOME/data/gate_v2_hand_labels.jsonl` before the next email. An invalid key or Enter re-prompts. Ctrl-C saves the labels already entered and exits. A later run resumes from that file. Votes stay under `$EMAIL_CLASSIFIER_HOME`. Append a prospective weekly slice without changing frozen rows:

```sh
node --experimental-strip-types models/factory/src/gate-v2-cli.ts append \
  --home "$EMAIL_CLASSIFIER_HOME" \
  --labeled "$EMAIL_CLASSIFIER_HOME/data/weekly.jsonl" \
  --slice week-2026-11-03 \
  --v1-gate "$EMAIL_CLASSIFIER_HOME/data/gate_ids.json" \
  --train "$EMAIL_CLASSIFIER_HOME/data/train_excluding_gate_v2.jsonl"
```

### Paired bootstrap

Compares two per-row prediction files on the same gate. Maps legacy v4 labels (`respond → reply`, `archive`/`mark-read` → `not-needed`). Reports needs-Gavin recall with a CI, auto-clear rate on the post-filter inbox stream, the recall/auto-clear curve, unsubscribe precision, per-class P/R/F1, paired deltas, era slices, the govdash slice, and the filter-handled slice. Pass `--reply-a` and `--reply-b` to score reply recall on the historical reply slice only.

```sh
node --experimental-strip-types models/factory/src/paired-compare-cli.ts \
  --a "$EMAIL_CLASSIFIER_HOME/eval/predictions/candidate-v2.jsonl" \
  --b "$EMAIL_CLASSIFIER_HOME/eval/predictions/incumbent-v2.jsonl"
```

Emit those prediction files with `models/email-classifier/src/emit_predictions.py`.

### Blind A/B (gavin-voice and gavin-review)

Randomized unlabeled pairs, votes on a local file, win rate with CI, and remaining votes to the goals. `--mode detect` scores real-vs-model detection. `--mode keep` rates only the candidate adapter generations, one unlabeled text per prompt. Endpoints must be loopback. Generation files may be the existing `generations.json` (`--a-arm ft`).

```sh
# voice: candidate vs v3, email and text scored separately
node --experimental-strip-types models/factory/src/blind-ab-cli.ts prepare \
  --holdout "$GAVIN_VOICE_LOCAL/evals/holdout.jsonl" \
  --a "$GAVIN_VOICE_LOCAL/evals/results-candidate/generations.json" --a-arm ft \
  --b "$GAVIN_VOICE_LOCAL/evals/results-v3/generations.json" --b-arm ft \
  --out-dir "$GAVIN_VOICE_LOCAL/evals/ab/candidate-vs-v3"
node --experimental-strip-types models/factory/src/blind-ab-cli.ts vote \
  --pairs "$GAVIN_VOICE_LOCAL/evals/ab/candidate-vs-v3/pairs.json" \
  --votes "$GAVIN_VOICE_LOCAL/evals/ab/candidate-vs-v3/votes.jsonl"
node --experimental-strip-types models/factory/src/blind-ab-cli.ts score \
  --key "$GAVIN_VOICE_LOCAL/evals/ab/candidate-vs-v3/key.json" \
  --votes "$GAVIN_VOICE_LOCAL/evals/ab/candidate-vs-v3/votes.jsonl"

# review: adapter vs base, then keep ratings
node --experimental-strip-types models/factory/src/blind-ab-cli.ts prepare \
  --holdout "$GAVIN_REVIEW_LOCAL/evals/holdout.jsonl" \
  --a "$GAVIN_REVIEW_LOCAL/evals/results-v1/generations.json" --a-arm ft \
  --b "$GAVIN_REVIEW_LOCAL/evals/results-v1/generations.json" --b-arm base \
  --out-dir "$GAVIN_REVIEW_LOCAL/evals/ab/v1-vs-base"
```

The write-like-gavin A/B commands stay on that app's rewrite path; this harness is the shared instrument for the two fine-tunes.

## Local model workers

Nothing here enrolls hosts, deploys a worker service, discovers hardware, or enables remote execution. The old MLX/CUDA profiles are fixtures, not enrollment. To try the isolated fixture on an independent host, sign in to that host using your normal approved OS or SSH access and obtain a checkout through your normal repository access. With Node 24 and the repo dependencies installed, run:

```sh
npm --prefix models/factory run smoke:worker -- --opt-in
```

The smoke uses a fresh in-memory queue and inventory, a no-op fixture serving adapter, and an allowlisted CPU calculation. It needs no cluster, database, model provider, mail, or GPU credentials and accepts no payload, command or URL. Expect a checksum over 256 synthetic samples, `leaseReleased: true`, an `UNAPPROVED` diagnostic for the rejected fixture, and `acceleratorCheck.status: "skipped"`. This verifies dispatch, not accelerator hardware or remote connectivity.

For a separately approved integration, compose `WorkerCoordinatorLive` with `WorkerInventory`, `WorkerQueue` and the host's `ServingController`. In your trusted local integration, explicitly enroll with `yield* inventory.upsertWorker(approvedRecord)` or validate fleet intent and locally verified GPU/memory evidence with `adaptFleetHostToWorkerCandidate` first. Keep real inventory outside git. Use pseudonymous worker and host IDs, the same stable physical device ID for every alias, a measured spare budget after reserve, and a verified memory type (not system RAM for CUDA). Start with synthetic data and explicitly permit only the intended tasks. Use `recordHeartbeat` for fresh local measurements, including reachability, occupancy, and handoff availability. Fleet approval alone never enrolls a worker. A result such as `{"eligible":false,"reasons":["STALE_HEARTBEAT","INSUFFICIENT_FREE_MEMORY"]}` means the job stays queued until an eligible worker can lease it.

Use `PostgresWorkerQueue` only with an authorized database and the same queue for every dispatcher managing a device; the in-memory layer cannot fence across processes. A DB owner must apply `001_model_factory_outcomes.sql` and `003_model_worker_data_class.sql` before starting the new dispatcher. Grant its authenticated role only the needed queue-table access (`SELECT`, `INSERT`, `UPDATE`); use your approved secret distribution and TLS policy. No Kubernetes RBAC or privileged agent is needed. Stop old dispatchers and resolve existing leases before switching legacy worker IDs to canonical physical device IDs. Make serving pause cooperative and wait for it to release memory; resume must be idempotent. Both are keyed by physical device. Treat the runner return as provisional: publish only after `runNext` succeeds; do not write artifacts from inside its callback.

To roll back, stop running the smoke (there is no persistent state). For an enrolled worker, run `yield* inventory.setWorkerState(workerId, "draining")` in the integration, stop dispatchers before reverting the code, and confirm any running work has finished and serving is healthy. Use `yield* inventory.setWorkerState(workerId, "active")` to re-enable on the new code. A crash, lost heartbeat during a run or failed resume leaves the device fenced. Stop dispatch for that device and verify the previous job and coordinator have stopped and serving is healthy before running:

```ts
yield *
  queue.recoverDeviceLease(physicalDeviceId, {
    confirmedJobStopped: true,
    confirmedServingHealthy: true,
    reason: "Operator verified the previous run stopped and serving recovered",
  });
```

Recovery interrupts the abandoned queue entry, never replays it. Keep the additive database column on code rollback; do not run old dispatchers against queued non-synthetic jobs, since they cannot enforce data class admission.
