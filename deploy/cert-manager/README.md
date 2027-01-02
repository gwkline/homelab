# cert-manager

cert-manager issues and renews the client and server certificates for [Barman Cloud](../plugin-barman-cloud/README.md). The base vendors the [v1.22.0 release manifest](https://github.com/cert-manager/cert-manager/releases/download/v1.22.0/cert-manager.yaml), formatted with `oxfmt`; Kustomize pins the controller, webhook, CA injector and HTTP-01 solver images by digest.

On a manual install, run from the repo root. For a rebuild, replace the kubeconfig path with the intended rebuild cluster's kubeconfig.

```sh
export KUBECONFIG="$HOME/kubeconfig-homelab"
kubectl apply --server-side -k deploy/cert-manager/base
kubectl wait --for=condition=Established crd/certificates.cert-manager.io crd/issuers.cert-manager.io --timeout=180s
kubectl -n cert-manager rollout status deploy/cert-manager-webhook --timeout=300s
for kind in validatingwebhookconfiguration mutatingwebhookconfiguration; do
  kubectl wait '--for=jsonpath={.webhooks[0].clientConfig.caBundle}' "$kind/cert-manager-webhook" --timeout=180s
done
```

Server-side apply avoids the client-side annotation size limit on the CRDs. On a clean rebuild, the [bootstrap stack](../../tools/bootstrap-iac/README.md) can install this base instead. For upgrades, re-vendor the release manifest, reformat it and update the image pins together.
