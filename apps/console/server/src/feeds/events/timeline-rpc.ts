import type { KubernetesError } from "@homelab/k8s/errors";
import type { Kubernetes } from "@homelab/k8s/kubernetes";
import { Layer } from "effect";
import type { Config, FileSystem } from "effect";
import type { HttpClient, HttpRouter } from "effect/http";

import { servicesRpc } from "../services/services-rpc.ts";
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
> => Layer.mergeAll(servicesRpc(kubernetes), eventsRpc(kubernetes));
