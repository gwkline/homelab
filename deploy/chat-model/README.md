# chat-model

[llama.cpp](https://github.com/ggml-org/llama.cpp) serving [Qwen3 8B (Q4_K_M)](https://huggingface.co/Qwen/Qwen3-8B-GGUF) on the RTX 3060 Ti in `gkline-desktop`. Console's [Ask](../../docs/console/ask.md) is its only client, over an OpenAI-compatible API at `chat-model.agents.svc.cluster.local:8080`, under the model ID `qwen3:8b`. The server runs with `--jinja` so Ask can send native `tools` and read `tool_calls`. Prompts stay in the cluster; the only outbound request is the first-start weight download, pinned by revision and SHA-256.

No secrets, so there is no row to add to `docs/secrets-inventory.md`.

## Host setup (once, on gkline-desktop)

The NVIDIA driver must already work (`nvidia-smi`). k3s needs the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) to run GPU pods: install `nvidia-container-toolkit` from NVIDIA's apt repository, then restart k3s so it detects the runtime.

```sh
sudo systemctl restart k3s-agent   # k3s on a server node
sudo grep nvidia /var/lib/rancher/k3s/agent/etc/containerd/config.toml
```

## Apply

Neither the deployer nor `clusters/home` applies this base. With the homelab kubeconfig:

```sh
KC=~/kubeconfig-homelab
kubectl --kubeconfig "$KC" get runtimeclass nvidia
kubectl --kubeconfig "$KC" apply -k deploy/chat-model/base
kubectl --kubeconfig "$KC" apply -k deploy/console/base   # egress policy to the model
kubectl --kubeconfig "$KC" -n agents rollout status deploy/chat-model --timeout=30m
```

The first start downloads about 5 GB. Re-run the `apply` after changing anything here, including an image update.

## GPU memory

The card has 8 GB and the [email classifier's GPU service](../email-classifier/gpu/README.md) may be holding part of it. llama.cpp decides at startup how many layers fit and runs the rest on CPU, so answers get slower rather than the pod failing. Check what it chose:

```sh
kubectl --kubeconfig "$KC" -n agents logs deploy/chat-model -c llama-server | grep -iE 'offload|fit'
nvidia-smi   # on gkline-desktop
```

After freeing VRAM, restart the deployment so it fits again. If `nvidia-smi` shows no `llama-server` process, the pod is running on CPU only.
