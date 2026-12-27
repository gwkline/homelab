// Pinned host and cluster-recovery versions. Override K3S_* / TAILSCALE_* via
// env only for a deliberate upgrade; version and installer sha256 change together.

// renovate: datasource=github-releases depName=k3s-io/k3s versioning=regex:^v(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)\+k3s(?<build>\d+)$
export const K3S_VERSION = "v1.36.6+k3s1";
export const K3S_INSTALLER_SHA256 =
  "46177d4c99440b4c0311b67233823a8e8a2fc09693f6c89af1a7161e152fbfad";

// renovate: datasource=github-releases depName=tailscale/tailscale extractVersion=^v(?<version>.+)$
export const TAILSCALE_VERSION = "1.104.7";
export const TAILSCALE_INSTALLER_SHA256 =
  "4207f322e10ad26b3054abe7c99dfb54da09843c8d0a50d0a82f8eff4972a0d1";

// renovate: datasource=helm depName=tailscale-operator registryUrl=https://pkgs.tailscale.com/helmcharts
export const TS_CHART_VERSION = "1.104.7";

// renovate: datasource=helm depName=policy-controller registryUrl=https://sigstore.github.io/helm-charts
export const POLICY_CHART_VERSION = "0.10.8";

// renovate: datasource=helm depName=longhorn registryUrl=https://charts.longhorn.io
export const LONGHORN_CHART_VERSION = "1.13.1";
// longhorn-<version>.tgz from the longhorn/charts release; bump with the version.
export const LONGHORN_CHART_SHA256 =
  "8f1fce6959cb6fd900213d56a2b9ae39764302bfc26f08df6e81d12c7f834f4d";
