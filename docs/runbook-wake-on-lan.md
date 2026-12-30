# Wake a wired machine from Console

This is a power-on request, not a reset. The sender must run as an unprivileged service on an always-on host on the sleeping machine's wired broadcast domain, independent of that machine. Keep the Console action executor reachable while the target sleeps. Do not forward ports from the WAN, expose the sender publicly, or grant host shell, privileged pods, or additional cluster API permissions.

## Prepare the target

1. Check the actual wired NIC and board support wake from soft off (S5). In firmware, enable PCIe/LAN wake and verify that the NIC retains standby power in S5; low-power settings such as ErP can prevent that. Check the motherboard documentation before changing a setting.
2. Reserve a stable address for the wired NIC on the router. If Wi-Fi remains in use, reserve its address separately and verify which interface k3s uses. See the [DHCP-related outage](https://github.com/gwkline/homelab/issues/895).
3. On the target, identify the wired interface with `ip -brief link`. Substitute its name for `WIRED_IFACE` below. Look for `g` in `Supports Wake-on`, and record the original `Wake-on` value before making changes:

   ```sh
   sudo ethtool WIRED_IFACE
   command -v ethtool
   ```

4. Create `/etc/systemd/system/wake-on-lan.service` with `sudoedit`. Substitute the same interface and the absolute `ethtool` path from the previous step. This changes only the NIC's wake flag; leave DHCP, routes and other link settings alone.

   ```ini
   [Unit]
   Description=Enable magic-packet wake on the wired NIC
   BindsTo=sys-subsystem-net-devices-WIRED_IFACE.device
   After=sys-subsystem-net-devices-WIRED_IFACE.device

   [Service]
   Type=oneshot
   ExecStart=/usr/sbin/ethtool -s WIRED_IFACE wol g
   RemainAfterExit=yes

   [Install]
   WantedBy=multi-user.target
   ```

   For names containing characters needing systemd escaping, obtain the device unit name with `systemd-escape --path --suffix=device /sys/subsystem/net/devices/WIRED_IFACE`. Enable the unit and verify `Wake-on: g`; check again after the next separately authorized reboot. If the network manager overrides the flag, resolve the setting using that manager's per-interface WoL option instead.

   ```sh
   sudo systemctl daemon-reload
   sudo systemctl enable --now wake-on-lan.service
   sudo ethtool WIRED_IFACE
   ```

## Opt in privately

- Provision the dedicated bearer in 1Password; project it as a restricted file using the [secrets inventory](secrets-inventory.md) and deliver the same bearer as a restricted file to the sender. Do not paste it into commands, manifests, or logs.
- Run the Console server binary with `CONSOLE_WOL_SENDER_ONLY=true` on the always-on host. Set `CONSOLE_WOL_LISTEN_HOST` to a specific private IPv4 bind address (loopback behind a TLS reverse proxy is preferred), `CONSOLE_WOL_TARGETS_FILE` to a restricted JSON file of `[{"alias":"desktop","mac":"02:00:00:00:00:01","broadcast":"192.0.2.255"}]` (documentation values only), and `CONSOLE_WOL_SENDER_TOKEN_FILE` to the bearer file. The sender listens on TCP 8790 and can send only the configured magic packets, to UDP port 9. Run one sender instance; the sender's per-target cooldown applies even when concurrent requests reach different Console processes.
- Put a private HTTPS proxy with a trusted certificate in front of the sender. Limit inbound access to the action executor, and authorize only the specific destination and TCP port in the executor's egress policy in a separately reviewed opt-in configuration. Do not widen the existing policy generally.
- Set executor variables `CONSOLE_WOL_ENABLED=true`, `CONSOLE_WOL_OWNER` (the Console identity name, mapped to exactly one login in the Console users file and also in `CONSOLE_ACTION_ACTORS`), `CONSOLE_WOL_ALLOWED_ALIASES` (space- or comma-separated slugs), `CONSOLE_WOL_SENDER_URL` (the full private HTTPS `/wake` URL), and `CONSOLE_WOL_SENDER_TOKEN_FILE`. Keep these private. Wake status is process-local: use one executor replica with no rollout overlap when opting in if consistent polling is needed. Wake audit records are retained separately and visible in Console Activity only to the uniquely mapped owner; status is cleared on process restart.
- To enable automated recovery observations, mount a trusted, read-only evidence directory at `CONSOLE_WOL_EVIDENCE_DIR`. An independent observer must atomically publish `ALIAS.json` with `alias`, an ISO UTC `checkedAt`, nullable ISO UTC `hostHeartbeatAt` and `nodeLeaseRenewedAt`, and booleans `nodeReady` and `servicesRecovered`. Only mark services recovered after the required independent checks below. Old, absent, or malformed evidence does not advance recovery. The base deployment does not configure an observer; check recovery independently if no observer is enabled.

## Verify and roll back

1. Verify actual soft-off wake only in a **separately authorized idle window**. Check active backups and writers, notify affected users, and use a graceful local shutdown. Verify the always-on sender and Console remain available.
2. As the Console owner, request `WakeMachine` through the authenticated Console action RPC with the fixed alias and repeat it as confirmation. Query `GetWakeStatus` with that alias. A sent packet is not proof the machine woke. An unreachable machine is not proven powered off. The ten-minute timeout does not trigger another action.
3. Independently verify all of the following before calling it recovered:
   - A fresh Kubernetes node lease renewed after the request and node Ready.
   - The expected NAS filesystem is mounted from the intended NAS export.
   - Backup status is current and healthy and writers resumed normally.
   - The desktop service is ready and actually responds.
   - Each expected user-facing route works from its normal client network.
4. To roll back, disable the Console feature first, then stop the LAN sender and withdraw the narrowly scoped proxy/firewall/egress and secret mounts through the opt-in configuration. On the target:

   ```sh
   sudo systemctl disable --now wake-on-lan.service
   sudo rm /etc/systemd/system/wake-on-lan.service
   sudo systemctl daemon-reload
   sudo ethtool -s WIRED_IFACE wol ORIGINAL_FLAGS
   ```

   Substitute the original wake flags, typically `d` if previously disabled. Restore only the firmware settings changed for WoL if they are no longer wanted.

WoL does not recover a running but hung OS or kernel panic. It requires standby power and a wake-capable NIC state; after AC loss some machines must be booted locally before wake works again. There is no automatic power cycling, workload restart, force deletion or storage intervention.
