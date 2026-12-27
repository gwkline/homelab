# Model adapter and eval harness

`@homelab/model-eval` defines a provider-neutral Effect `ModelAdapter` service. Provide an adapter with `Effect.provideService(ModelAdapter, adapter)` and run `runEvalSuite(suite)` for a JSON-serializable report. The report records stable suite/case identifiers, adapter/model/version provenance, outcomes and durations, not requests, completions, tool arguments or raw errors. Use synthetic data and non-sensitive identifiers; the supplied fixture suite is for scripted adapters, not a benchmark of model quality.

Run the in-memory example from the repository root (Node 24 or Bun):

```sh
node packages/model-eval/examples/run-eval.ts
```

## Adapter boundaries

- `makeFakeAdapter` scripts deterministic completions, delays and invalid responses in memory. It needs no model, account or network.
- `makeOpenAiLoopbackAdapter` accepts an HTTP(S) origin such as `http://127.0.0.1:8080` and posts only to `/v1/chat/completions`. Every invocation checks all DNS answers and connects directly to a checked loopback address. It refuses URL credentials, redirects and non-loopback destinations. It sends no authorization, cookies or ambient proxy credentials. This guards the client connection, not what a loopback server might do with the data; use only a trusted local server.
- Both adapters validate requests, enforce declared operations and bound UTF-8 input size. The loopback adapter also bounds the outbound JSON and streamed inbound body (including its envelope); the fake bounds completion text. Timeouts fail with a typed error. Caller interruption cancels the operation rather than returning a completion; the harness records it as `cancelled`.

A future local MLX adapter can implement the same service, declare its own capabilities and map inference to the typed result/errors. A remote adapter must be separate and explicitly opted into, with consent and a policy for both data sources and destinations checked before sending any payload. Neither has to add a provider SDK or make a network call merely to register an adapter. This package performs no model discovery and makes no claims about Console or model inference readiness.
