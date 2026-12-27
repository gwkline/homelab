import { OverviewEvidenceRpcs } from "@homelab/api/overview-evidence";
import { Layer } from "effect";
import { UiRpc } from "effect/ui";

import {
  OverviewEvidenceClient,
  OverviewEvidenceClientLive,
} from "./overview-evidence-client.ts";

export class GetOverviewEvidence extends UiRpc.QueryService<GetOverviewEvidence>()(
  "overview/GetOverviewEvidence",
  {
    client: OverviewEvidenceClient,
    group: OverviewEvidenceRpcs,
    refetchInterval: "30 seconds",
    staleTime: "15 seconds",
    tag: "GetOverviewEvidence",
  }
) {}

export const OverviewEvidenceQueries = GetOverviewEvidence.layer.pipe(
  Layer.provide(OverviewEvidenceClientLive)
);
