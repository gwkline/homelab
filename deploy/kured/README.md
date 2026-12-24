# kured — weekly node reboots, done k8s-native

Ubuntu unattended-upgrades installs security patches as they land, but `Automatic-Reboot` is disabled on every node, so nothing reboots on its own. kured watches `/var/run/reboot-required` and, in the fixed window **Sundays 04:00 America/New_York**, cordons, drains (PDBs respected), reboots, and uncordons — one node at a time (cluster lock, concurrency 1).

- agent-1 is the control plane: its Sunday reboot is a ~4-5 min API outage, the same shape the failure drills already measure.
- pg-primary drains (its PDB allows it) and restarts with the node — a brief Sunday-04:00 database blip, inside the nightly-backup quiet period.
- Weekly NAS backup (Mon 03:30) and nightly pg backup (02:17 UTC) never overlap the reboot window; backup jobs also carry `backoffLimit: 2`.

## Manual control

- Reboot everything now: `kubectl -n kube-system exec deploy/kured -- /usr/bin/kured --force-reboot`... see `kured --help` for the supported flags on the running version; the documented path is `kubectl kured` or touching the reboot sentinel on a node.
- Block a Sunday: annotate nodes with `kured.io/drain-block` (see kured docs) or scale the DS down.
