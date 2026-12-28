# Write-like-Gavin

An internal, retrieval-only writing assistant. It asks Knowledge for examples from one dedicated style namespace, then sends the draft (or topic and audience) and the cited excerpts to the in-cluster chat model. A rewrite is for review, not automatic sending or publication. The live setup and release checklist are in the [deployment runbook](../../deploy/write-like-gavin/README.md).

## Corpus boundary

Only import approved examples authored by Gavin, such as outbox messages, Gavin-authored iMessage turns, or published posts. Do not import incoming turns, whole threads, third-party writing, sensitive details or secrets. Never use the existing mixed `personal` namespace. This service does not collect these sources or determine whether content is approved. Keep imports, prompts, results and review artifacts in the homelab and out of git.

With the updated shared policies, the base permits egress only to Knowledge retrieval (including its in-cluster ingest proxy), the local chat model, and cluster DNS. It publishes no Ingress resource; pods in `agents` labeled `write-like-gavin-client: "true"` can read the rewrite and cited private excerpts with the dedicated bearer. App logs do not include request or response bodies. Keep `KNOWLEDGE_LOG_QUERIES` off, and do not enable model prompt/request logging or use remote model or embedding endpoints with the corpus. Network policy is not a guarantee against private details appearing in the authenticated endpoint's output; review before copying or forwarding any output.

## Commands

Run with the compiled `write-like-gavin` binary, or use `npm run start -w apps/write-like-gavin --` in place of the binary.

- `write-like-gavin serve`: `GET /healthz` for liveness, `GET /readyz` when Knowledge and the model answer, and authenticated `POST /v1/rewrite` with JSON such as `{"draft":"Could we move this to Thursday?","audience":"teammate","channel":"email"}`. Or send a non-blank `topic` with `audience`. Optional `topK` and Knowledge `filters` narrow retrieval; any supplied `namespace` must match the configured corpus. The response includes `rewrite`, `citations`, retrieval `mode` and `runId`, `namespace` and `model`. No exemplars yields HTTP 422, not an ungrounded rewrite. Knowledge's PostgreSQL backend currently does not implement tag matching.
- `write-like-gavin ingest <path>`: read a JSONL file with one `{"id":"opaque-stable-id","channel":"email","text":"Approved exemplar"}` per line, or a directory of `.md` and `.txt` files. Directory records use the relative filename as ID and the top-level subdirectory as channel (otherwise `writing`). The path in citations is `<channel>/<sha256-of-id>.md`; the namespace and path identify a stable document. Optional JSONL `title`, `audience`, `tags` and `createdAt` are accepted, but not indexed by Knowledge's inline version API. Knowledge hashes the supplied text and deduplicates repeated versions; the CLI reports accepted job IDs and duplicate counts, **not** completed jobs. It never syncs deletions from disk. Check job completion separately before evaluating the corpus.
- `write-like-gavin ab-prepare <cases.json> <pairs.json> <key.json>`: pass an array of `{"id":"opaque-case","request":{"draft":"…"},"ungrounded":"…"}`. Supply the ungrounded draft for the same request. Share only the randomized pairs with Gavin; keep the separate key (and the inputs) private.
- `write-like-gavin ab-synthetic <pairs.json> <key.json>`: prepare the blind [fine-tune vs v1 RAG review](#fine-tune-vs-v1-rag-synthetic) on synthetic data.
- `write-like-gavin ab-score <key.json> <votes.json>`: after the blind review, provide one `{"id":"opaque-case","preferred":"B","lightPass":true}` per pair, using `A`, `B` or `neither`. `lightPass` means "I would send the preferred version after a light pass"; set it to false for `neither`. The same command and vote format score both kinds of review. Record aggregate counts, not the writing samples or which cases won.

| Environment | Default |
| --- | --- |
| `PORT` | `3000` |
| `KNOWLEDGE_BASE_URL` | `http://knowledge-retrieval-http.agents.svc:3000` |
| `CHAT_MODEL_BASE_URL` | `http://chat-model.agents.svc.cluster.local:8080` |
| `CHAT_MODEL_NAME` | `gavin-voice`; the base selects the installed `qwen3:8b` alias |
| `STYLE_CORPUS_NAMESPACE` | `style-corpus` |
| `DEFAULT_TOP_K` | `5` |
| `REQUEST_TIMEOUT_MS` | `15000` per upstream request |
| `KNOWLEDGE_API_TOKEN` or `KNOWLEDGE_API_TOKEN_FILE` | Required for Knowledge |
| `WRITE_LIKE_GAVIN_TOKEN` or `WRITE_LIKE_GAVIN_TOKEN_FILE` | Required for HTTP serve and `ab-prepare` |

When `WRITE_LIKE_GAVIN_TOKEN_FILE` is set, the HTTP server reads it for each request with an Authorization header and does not fall back to the environment token if the file is empty or unreadable.

## Evaluation

`npm run eval:style -w apps/knowledge` runs an offline fixture comparison over invented sent mail, iMessage and posts using the Knowledge eval rankers and production RRF. It does not exercise PostgreSQL or measure Gavin's voice.

Inside the homelab, `npm run eval:style -w apps/knowledge -- --held-out /private/style-holdout.json` uses the actual Knowledge search. Supply held-out prompts (not indexed verbatim) and label the expected corpus paths in advance: `[{"query":"an unseen prompt","relevantPaths":["email/<digest>.md"]}]`. Keep the inputs private; the report contains aggregate metrics, not queries. The baseline gates at k=3 are recall ≥ 0.80, MRR ≥ 0.80 and precision ≥ 0.25. No private-corpus score or Gavin preference is recorded yet.

### Fine-tune vs v1 RAG (synthetic)

`ab-synthetic` puts the same ten invented requests to both arms and shuffles each pair:

- **v1 RAG** is this service's rewrite code and prompt. Retrieval is replaced by the invented exemplars for the request's channel in [`ab-synthetic.ts`](src/ab-synthetic.ts), so Knowledge is not called.
- **Fine-tune** is the [gavin-voice adapter](../../models/gavin-voice/SERVING.md), sent one user turn that names the channel, with no system prompt, no exemplars and no `model` field.

It reads no corpus and needs no token or cluster access. Run both models on your own machine, then:

```sh
make -C models/gavin-voice serve-adapter   # fine-tune on 127.0.0.1:8931
llama-server -hf Qwen/Qwen3-8B-GGUF:Q4_K_M --alias qwen3:8b --reasoning off --port 8080   # v1 base model
npm run start -w apps/write-like-gavin -- ab-synthetic "$HOME/ab-pairs.json" "$HOME/ab-key.json"
# read ab-pairs.json only, write ab-votes.json, then:
npm run start -w apps/write-like-gavin -- ab-score "$HOME/ab-key.json" "$HOME/ab-votes.json"
```

Run the two servers in their own shells. `FINETUNE_BASE_URL` (default `http://127.0.0.1:8931`), `CHAT_MODEL_BASE_URL` (default `http://127.0.0.1:8080`), `CHAT_MODEL_NAME` (default `qwen3:8b`), `DEFAULT_TOP_K` and `REQUEST_TIMEOUT_MS` (default `120000` here) override the defaults. Existing output files are never overwritten, and nothing is written if either model fails.

A synthetic run checks the two inference paths and the blind review. It does not show which arm sounds like Gavin: the exemplars are an invented author's, so this is no basis for saying the fine-tune beats v1 RAG. That judgment needs the same review over Gavin's verified corpus, which stays held.
