# Barman Cloud for CloudNativePG

The base vendors [plugin-barman-cloud v0.16.0](https://github.com/cloudnative-pg/plugin-barman-cloud/releases/download/v0.16.0/manifest.yaml), formatted with `oxfmt` and without the generated Secret that held only the public sidecar image reference. Kustomize pins the operator and injected sidecar images by digest. The upstream Issuer and two Certificates provide mTLS for the CNPG operator's plugin connection.

Install after [CloudNativePG](../cnpg/README.md) and [cert-manager](../cert-manager/README.md) are ready. Run from the repo root. For a rebuild, replace the kubeconfig path with the intended rebuild cluster's kubeconfig.

```sh
export KUBECONFIG="$HOME/kubeconfig-homelab"
kubectl apply -k deploy/operator-policies/base
kubectl apply --server-side -k deploy/plugin-barman-cloud/base
kubectl wait --for=condition=Established crd/objectstores.barmancloud.cnpg.io --timeout=180s
kubectl -n cnpg-system wait --for=condition=Ready certificate/barman-cloud-client certificate/barman-cloud-server --timeout=180s
kubectl -n cnpg-system rollout status deploy/barman-cloud --timeout=300s
```

The operator policies also require the ESO and image-policy namespaces. On a clean manual rebuild, defer the policy command to the [operator-policy step](../../docs/rebuild-runbook.md#37-tailscale-operator) after all namespaces exist, or let the [bootstrap stack](../../tools/bootstrap-iac/README.md) install the plugin and policies. Installing the plugin does not enable backups; follow the [PITR runbook](../../docs/runbook-postgres-pitr.md) for credentials and activation. For upgrades, re-vendor and reformat the manifest, omit the generated image-only Secret again, and update both image pins.
