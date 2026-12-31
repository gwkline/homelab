import { Effect, FileSystem, Layer } from "effect";
import type { HttpClientResponse } from "effect/http";
import { HttpClient, HttpClientRequest } from "effect/http";

import { connect, resolveEndpoint } from "../endpoint.ts";
import type { Connected, Endpoint } from "../endpoint.ts";
import { KubernetesActions } from "./actions.ts";
import { actionError, actionErrorForStatus } from "./errors.ts";
import type { ActionError } from "./errors.ts";
import {
  decodeCreatedJob,
  decodeCreateJobInput,
  decodeCronJobActionInput,
  decodeDeleteAnswer,
  decodeDeleteJobInput,
  decodeUpdatedCronJob,
} from "./schemas.ts";
import type {
  CronJobActionInput,
  CreateJobInput,
  DeleteJobInput,
} from "./schemas.ts";

// The live layer of the action boundary. Every request resolves the same
// endpoint and rotating token as the read side, then sends one POST, DELETE
// or PATCH. The API server's answer is decoded by the same schemas the
// reads use, so an action result and a watch event describe the object the
// same way.

const REQUEST_TIMEOUT = "10 seconds";

const authenticated = (
  connected: Connected,
  request: HttpClientRequest.HttpClientRequest
): HttpClientRequest.HttpClientRequest =>
  connected.token === ""
    ? request
    : HttpClientRequest.bearerToken(connected.token)(request);

// Server-side dry-run is a query flag, not a different route: the API
// server validates and answers exactly as it would persist, then writes
// nothing. Keeping it a flag means the same code path is proven for both.
const dryRunQuery = (dryRun: boolean): string => (dryRun ? "?dryRun=All" : "");

const perform = (
  client: HttpClient.HttpClient,
  endpoint: Endpoint,
  fs: FileSystem.FileSystem,
  action: string,
  build: (connected: Connected) => HttpClientRequest.HttpClientRequest
): Effect.Effect<unknown, ActionError> =>
  Effect.gen(function* () {
    const connected = yield* connect(endpoint).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.mapError(() =>
        actionError(
          "config",
          `cannot read the service-account token while ${action}`
        )
      )
    );
    const response: HttpClientResponse.HttpClientResponse =
      yield* HttpClient.withScope(client)
        .execute(build(connected))
        .pipe(
          Effect.mapError(() =>
            actionError(
              "transport",
              `cannot reach the API server while ${action}`
            )
          ),
          // Before the status check: a timeout stays a transport failure, not a
          // refusal the server never made.
          Effect.timeoutOption(REQUEST_TIMEOUT),
          Effect.flatMap((answer) =>
            answer._tag === "None"
              ? Effect.fail(
                  actionError("transport", `timed out while ${action}`)
                )
              : Effect.succeed(answer.value)
          )
        );
    if (response.status < 200 || response.status >= 300) {
      return yield* actionErrorForStatus(response.status, action);
    }
    return yield* response.json.pipe(
      Effect.mapError(() =>
        actionError(
          "decode",
          `the API server's answer while ${action} was not JSON`
        )
      )
    );
    // Scoped, so a refused answer's unread body is aborted with it.
  }).pipe(Effect.scoped);

const jobsPath = (namespace: string): string =>
  `/apis/batch/v1/namespaces/${encodeURIComponent(namespace)}/jobs`;

const cronJobsPath = (namespace: string, name: string): string =>
  `/apis/batch/v1/namespaces/${encodeURIComponent(namespace)}/cronjobs/${encodeURIComponent(name)}`;

const createRequest =
  (
    input: CreateJobInput
  ): ((connected: Connected) => HttpClientRequest.HttpClientRequest) =>
  (connected) => {
    const request = HttpClientRequest.post(
      `${connected.base}${jobsPath(input.namespace)}${dryRunQuery(input.dryRun)}`
    ).pipe(
      HttpClientRequest.acceptJson,
      // The manifest travels unchanged: the input schema proved it is a
      // batch/v1 Job, and the fields Console does not model must survive.
      HttpClientRequest.bodyJsonUnsafe(input.manifest)
    );
    return authenticated(connected, request);
  };

const deleteRequest =
  (
    input: DeleteJobInput
  ): ((connected: Connected) => HttpClientRequest.HttpClientRequest) =>
  (connected) => {
    const policy = input.propagationPolicy ?? "Background";
    const query = [
      `propagationPolicy=${encodeURIComponent(policy)}`,
      ...(input.dryRun ? ["dryRun=All"] : []),
    ].join("&");
    const request = HttpClientRequest.delete(
      `${connected.base}${jobsPath(input.namespace)}/${encodeURIComponent(input.name)}?${query}`
    ).pipe(HttpClientRequest.acceptJson);
    return authenticated(connected, request);
  };

const suspendedRequest =
  (
    input: CronJobActionInput,
    suspended: boolean
  ): ((connected: Connected) => HttpClientRequest.HttpClientRequest) =>
  (connected) => {
    const request = HttpClientRequest.patch(
      `${connected.base}${cronJobsPath(input.namespace, input.name)}${dryRunQuery(input.dryRun)}`
    ).pipe(
      HttpClientRequest.acceptJson,
      HttpClientRequest.bodyJsonUnsafe({ spec: { suspend: suspended } }),
      // Set after the body: the body's own header is application/json, but a
      // CronJob patch must be a JSON merge patch.
      HttpClientRequest.setHeader(
        "content-type",
        "application/merge-patch+json"
      )
    );
    return authenticated(connected, request);
  };

export const KubernetesActionsLive = Layer.effect(
  KubernetesActions,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const endpoint = yield* resolveEndpoint;
    const fs = yield* FileSystem.FileSystem;

    const createJob = (input: CreateJobInput) =>
      Effect.gen(function* () {
        const decoded = yield* decodeCreateJobInput(input);
        const answer = yield* perform(
          client,
          endpoint,
          fs,
          "creating a job",
          createRequest(decoded)
        );
        return yield* decodeCreatedJob(answer);
      });

    const deleteJob = (input: DeleteJobInput) =>
      Effect.gen(function* () {
        const decoded = yield* decodeDeleteJobInput(input);
        const answer = yield* perform(
          client,
          endpoint,
          fs,
          "deleting a job",
          deleteRequest(decoded)
        );
        return yield* decodeDeleteAnswer(answer);
      });

    const setSuspended = (input: CronJobActionInput, suspended: boolean) =>
      Effect.gen(function* () {
        const decoded = yield* decodeCronJobActionInput(input);
        const answer = yield* perform(
          client,
          endpoint,
          fs,
          suspended ? "suspending a cronjob" : "resuming a cronjob",
          suspendedRequest(decoded, suspended)
        );
        return yield* decodeUpdatedCronJob(answer);
      });

    return KubernetesActions.of({
      createJob,
      deleteJob,
      resumeCronJob: (input) => setSuspended(input, false),
      suspendCronJob: (input) => setSuspended(input, true),
    });
  })
);
