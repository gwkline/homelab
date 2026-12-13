import type { KubernetesError } from "@homelab/k8s/errors";
import type { Kubernetes } from "@homelab/k8s/kubernetes";
import type { Config, FileSystem, Layer } from "effect";
import type { HttpClient, HttpRouter } from "effect/http";

import { eventsRpc } from "./events-rpc.ts";

type KubernetesBoundary = Layer.Layer<
  Kubernetes,
  Config.ConfigError | KubernetesError,
  FileSystem.FileSystem | HttpClient.HttpClient
>;
export const timelineRpc = (
  kubernetes: KubernetesBoundary
): Layer.Layer<
  never,
  Config.ConfigError | KubernetesError,
  HttpRouter.HttpRouter
> => eventsRpc(kubernetes);
