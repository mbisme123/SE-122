# Gemini Embedding Adapter Design

## Intent

Replace the local Ollama embedding provider with the Gemini Developer API so the existing knowledge indexing and retrieval pipeline can run without a locally hosted embedding model.

## Goals

- Preserve the existing `EmbeddingProvider` contract and 1,024-dimensional Chroma records.
- Use `gemini-embedding-2` through the REST `batchEmbedContents` endpoint.
- Read `GEMINI_API_KEY` only on the server and send it in `x-goog-api-key`.
- Keep the current 15-second maximum timeout and safe `EMBEDDING_UNAVAILABLE` errors.
- Validate response count, vector dimensions and finite numeric values before returning vectors.

## Non-goals

- Do not retain a runtime Ollama/Gemini provider switch.
- Do not add the Google GenAI SDK or another dependency.
- Do not migrate or delete existing Ollama vectors automatically.
- Do not add Gemini text generation for T06.

## Constraints

- The API key must never appear in a URL, public response, log or committed file.
- The endpoint is fixed in server composition; it is not configurable from `.env`.
- Unit tests may inject a local endpoint directly into the pure adapter.
- Existing indexed or published Ollama content must be recreated and re-indexed before it can be compared with Gemini query vectors.

## Approaches

1. **Selected: Gemini-only REST adapter using platform `fetch`.** This is the smallest change, adds no dependency and keeps the current domain boundary.
2. Keep Ollama and Gemini behind a provider selector. Rejected because the user asked to replace Ollama and the extra configuration and tests are unnecessary.
3. Use `@google/genai`. Rejected because the project needs only one embedding operation and the platform API already covers it.

## Design

`createGeminiEmbeddingAdapter(options)` implements `EmbeddingProvider`. It sends one batch request for the supplied text array to `v1beta/models/{model}:batchEmbedContents`, with one request per input text and `outputDimensionality: 1024`. It returns vectors in input order after full validation.

`getEmbeddingProvider()` requires `GEMINI_API_KEY`, accepts an optional `GEMINI_EMBEDDING_MODEL`, fixes the production endpoint to `https://generativelanguage.googleapis.com`, and constructs the adapter. Empty input performs no request. Network, timeout, HTTP, JSON and response-shape failures remain safe `EMBEDDING_UNAVAILABLE` errors.
