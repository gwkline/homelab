# Personal knowledge publish

The personal corpus is a directory on the NAS host, `/srv/personal-knowledge`, beside the archive at `/srv/nas`. `agents` enforces restricted Pod Security, which forbids `hostPath`, so the publisher CronJob runs in `backup`. `deploy/namespaces` declares that namespace with privileged enforcement, because hostPath is forbidden under baseline and restricted Pod Security.

`knowledge-personal-publish` runs daily at 08:36 America/New_York. It extracts iMessage markdown from `raw/imessage/chat.db` when that snapshot exists, then posts each markdown or text file under `corpus/` to `/v1/ingest/version` and posts `/v1/ingest/inventory` so deleted paths leave the index.

Gmail extraction is not enabled. `deploy/executor` is not deployed, and the previous Mac job reached Gmail through the Mac Executor connection. Email markdown already in the seeded corpus still publishes.

The Mac launchd job and the one-time seed are in [tools/personal-knowledge](../../tools/personal-knowledge/README.md).

## Deploy

After the deployer image and RBAC from this change are installed, a merge applies the `backup` namespace, the Knowledge ExternalSecrets, the CronJob, and the NetworkPolicy. The CronJob creates `/srv/personal-knowledge` and chowns it to UID 1000. The running deployer cannot install that image or grant itself the new RBAC; that one apply of `deploy/deployer/base` is still required. Until `backup/knowledge-api-token` exists, the job fails closed.
