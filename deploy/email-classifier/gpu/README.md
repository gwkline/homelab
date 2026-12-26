# Optional GPU classifier backend

The canonical email-classifier API stays in the restricted `email-agent` namespace. It can forward neural requests over certificate-verified HTTPS to one configured Tailscale peer, with a three-second timeout. A missing route, TLS failure, malformed response, wrong model version, or unavailable GPU falls back to the existing local CPU neural model. It never sends mail content to a cloud inference service. A successful response includes `inference_device: cuda:0`; CPU responses identify `cpu`.

The peer is not a new public service. The host endpoint binds only to `127.0.0.1:18080`, and Tailscale Serve exposes HTTPS port 8443 only to the tailnet. Restrict tailnet ACLs to the clients that are allowed to classify email. The namespace has default-deny egress; the `configure-route` command permits only TCP 8443 to the one peer's Tailscale IPv4 /32 and stores the address and certificate hostname in a non-secret ConfigMap. No DNS or broad internet egress is required. Both pods and host service avoid logging messages or request bodies.

## Host setup

Use the NVIDIA driver appropriate for the host and confirm actual PyTorch CUDA compute, not only `nvidia-smi`. Install the Python venv and the matching CUDA PyTorch wheel on the GPU host; install the same `transformers` version as the CPU server, plus FastAPI and uvicorn. The known-good tested versions were PyTorch 2.15.0+cu132, transformers 5.23.0, FastAPI 0.168.0 and uvicorn 0.56.0. Keep the model and mailbox data out of the public repository.

The checked-in systemd unit documents the current host paths and verified NAS UUID; adapt them to a different host/volume before installing. It requires the NAS to be mounted, validates its UUID, binds only loopback, and refuses to start without CUDA. The persistence drop-in keeps NVIDIA's persistence daemon running; after switching live from nouveau, ensure UVM and the character nodes exist and survive an idle interval. Enable the service and test `/readyz`, a synthetic `/predict`, and a restart before exposing its route. Add `tailscale serve --bg --https=8443 http://127.0.0.1:18080` without removing other existing Serve ports. Verify the HTTPS certificate and that the endpoint is available only under the tailnet's ACL.

From the homelab checkout with Node 24 and dependencies installed (`bun install --frozen-lockfile`), create the route with the operator's homelab kubeconfig:

    KUBECONFIG="$HOME/kubeconfig-homelab" node deploy/email-classifier/src/configure-route-main.ts --address <TAILNET_IPV4> --hostname <HOSTNAME.ts.net>

This creates a ConfigMap and a per-address egress NetworkPolicy. No private host identifiers are committed to the repository. Apply the base manifests only after testing a TLS call from the namespace, then verify predictions at the existing classifier URL. To stop using the GPU, remove the route ConfigMap and restart the classifier deployment; remove the GPU egress policy after the replacement is ready. The local CPU model remains present for fallback.

## Parity and performance gate

Before routing production traffic, compare the same fused weights with the live CPU endpoint on representative held-out messages, including all respond examples. Compare thresholded labels and high-confidence archive decisions, not merely top-class probabilities; reject incorrect version/device responses. Run the full frozen gate and compare historical predictions. Report sample composition and remember that the standing gate has no mark-read examples, so it cannot establish mark-read recall. Keep mailbox rows, model weights and per-message reports out of the repository. Record only aggregated timings and metrics in a private operator report.
