import assert from "node:assert/strict";
import test from "node:test";
import { watchProviderAccess } from "../../eval/providers/provider-access.ts";
import { GenerationError } from "../../src/contracts/ai.ts";

/** The knowledge module hides the status behind a failure of its own. */
const retrieveThrough = (fetchImpl: typeof fetch) => async () => {
  const response = await fetchImpl("http://127.0.0.1:9/v1/embeddings");
  if (!response.ok) throw new Error("DEPENDENCY_UNAVAILABLE");
  return "found";
};

test("a refused key or spent quota behind retrieval keeps its reason", async () => {
  const quota = { error: { code: "insufficient_quota" } };
  for (const [status, body, reason] of [
    [401, {}, "http_auth"],
    [403, {}, "http_auth"],
    [402, {}, "http_quota"],
    [429, quota, "http_quota"],
    // A rate limit or a server fault stays an ordinary lost retrieval.
    [429, {}, null],
    [500, quota, null],
  ] as const) {
    const access = watchProviderAccess(async () =>
      Response.json(body, { status }),
    );
    await assert.rejects(
      access.guard(retrieveThrough(access.fetch)),
      (error: unknown) =>
        reason === null
          ? !(error instanceof GenerationError)
          : error instanceof GenerationError && error.reason === reason,
      `${status} ${reason}`,
    );
  }
});

test("a refusal does not outlive the call that met it", async () => {
  let status = 401;
  const access = watchProviderAccess(async () => Response.json({}, { status }));
  const retrieve = access.guard(retrieveThrough(access.fetch));
  await assert.rejects(retrieve, GenerationError);
  status = 200;
  assert.equal(await retrieve(), "found");
  status = 500;
  await assert.rejects(
    retrieve,
    (error: unknown) => !(error instanceof GenerationError),
  );
});
