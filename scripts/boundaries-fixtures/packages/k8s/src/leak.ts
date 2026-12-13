// violation: a client imports another client
import { VictoriaMetrics } from "@homelab/victoriametrics/victoriametrics";

export const leak = typeof VictoriaMetrics;
