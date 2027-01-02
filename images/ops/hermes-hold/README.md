# Temporary Hermes cutover commands

The eight plain-text source snapshots here are byte-for-byte Git blobs from `4fc727e0e0144791f986264c52f6204082016baf` (#1189, base `944bc1dd`). Drop `.snapshot` for the original repo path. SHA256SUMS covers the overlaid files. These are the hold-aware deploy and rollback sources and seven-target renderer; they use the normal locked dependencies and compile plugin. No email-agent RBAC.

Only the isolated build stage overlays these files. The regular programs and CronJobs are unchanged. Do not use the alternate commands until both workers are suspended and drained and the exact main release signature is verified. Follow the deployer hold runbook, substituting `/usr/local/lib/hermes-hold/` for `/usr/local/lib/deployer/` on **both** programs. Never downgrade while held. Remove the alternate build stage, COPY and directory after retirement.
