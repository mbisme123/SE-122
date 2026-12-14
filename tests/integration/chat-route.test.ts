import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool } from "pg";
import { migrate } from "../../scripts/migrate.ts";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import { closePool } from "../../src/server/db/pool.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});
const adapter = await import("../../src/server/chat-next-adapter.ts");
test("chat routes enforce session, origin, CSRF, ownership and bounded JSON", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL,
    runtimeUrl = process.env.TEST_DATABASE_URL;
  assert.ok(adminUrl && runtimeUrl);
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  const admin = new Pool({ connectionString: adminUrl });
  const issuer = `https://chat-route.invalid/${randomUUID()}`;
  const now = new Date();
  process.env.DATABASE_URL = runtimeUrl;
  await migrate(admin);
  await provisionLab(adminUrl, runtimeUrl);
  const users = await admin.query<{ id: string }>(
    "INSERT INTO public.users (issuer,subject,display_name,created_at) VALUES ($1,'a','A',$2),($1,'b','B',$2) RETURNING id",
    [issuer, now],
  );
  const tokens = users.rows.map(() => randomBytes(32).toString("base64url"));
  const hash = (x: string) => createHash("sha256").update(x).digest("hex");
  for (let i = 0; i < 2; i++)
    await admin.query(
      "INSERT INTO public.auth_sessions (token_hash,status,user_id,oidc_request,created_at,last_seen_at,expires_at,handshake_hash,auth_claimed) VALUES ($1,'authenticated',$2,NULL,$3,$3,$4,NULL,false)",
      [
        hash(tokens[i]),
        users.rows[i].id,
        now,
        new Date(now.getTime() + 3600000),
      ],
    );
  t.after(async () => {
    await admin.query(
      "DELETE FROM public.chat_conversations WHERE owner_id IN (SELECT id FROM public.users WHERE issuer=$1)",
      [issuer],
    );
    await admin.query(
      "DELETE FROM public.auth_sessions WHERE user_id IN (SELECT id FROM public.users WHERE issuer=$1)",
      [issuer],
    );
    await admin.query("DELETE FROM public.users WHERE issuer=$1", [issuer]);
    await closePool();
    await admin.end();
  });
  const config = readAuthConfig();
  const token = csrfToken(hash(tokens[0]), config);
  const request = (
    method: string,
    body?: string,
    options: {
      who?: number;
      origin?: string;
      csrf?: string;
      contentType?: string;
    } = {},
  ) =>
    new NextRequest(`${config.appUrl.origin}/api/conversations`, {
      method,
      headers: {
        ...(options.who !== undefined
          ? { cookie: `doan2_session=${tokens[options.who]}` }
          : {}),
        ...(options.origin ? { origin: options.origin } : {}),
        ...(options.csrf ? { "x-csrf-token": options.csrf } : {}),
        ...(options.contentType ? { "content-type": options.contentType } : {}),
      },
      ...(body !== undefined ? { body } : {}),
    });
  const good = {
    who: 0,
    origin: config.appUrl.origin,
    csrf: token,
    contentType: "application/json",
  };
  assert.equal((await adapter.conversationsGet(request("GET"))).status, 401);
  assert.equal(
    (
      await adapter.conversationsPost(
        request("POST", "{}", { ...good, origin: "https://evil.test" }),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await adapter.conversationsPost(
        request("POST", "{}", { ...good, csrf: "bad" }),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await adapter.conversationsPost(
        request("POST", "{}", { ...good, contentType: "text/plain" }),
      )
    ).status,
    400,
  );
  for (const body of [
    '{"title":"a","title":"b"}',
    '{"unknown":"x"}',
    '{"title":',
    JSON.stringify({ title: "x".repeat(9000) }),
  ])
    assert.ok(
      (await adapter.conversationsPost(request("POST", body, good))).status >=
        400,
    );
  const created = await adapter.conversationsPost(request("POST", "{}", good));
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("cache-control"), "private, no-store");
  const data = await created.json();
  const oversizedContent = "😀".repeat(3000);
  const oversizedBody = JSON.stringify({ content: oversizedContent });
  assert.ok(Array.from(oversizedContent).length <= 4000);
  assert.ok(Buffer.byteLength(oversizedBody, "utf8") > 8192);
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = async () => {
    providerCalls++;
    throw new Error("Unexpected provider call");
  };
  try {
    const before = await admin.query(
      "SELECT count(*)::int AS count FROM public.chat_turns WHERE conversation_id=$1",
      [data.data.id],
    );
    const response = await adapter.conversationMessagesPost(
      request("POST", oversizedBody, good),
      data.data.id,
    );
    assert.equal(response.status, 413);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const after = await admin.query(
      "SELECT count(*)::int AS count FROM public.chat_turns WHERE conversation_id=$1",
      [data.data.id],
    );
    const messages = await admin.query(
      "SELECT count(*)::int AS count FROM public.chat_messages WHERE conversation_id=$1",
      [data.data.id],
    );
    assert.equal(after.rows[0].count, before.rows[0].count);
    assert.equal(messages.rows[0].count, 0);
    assert.equal(providerCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(
    (
      await adapter.conversationGet(
        request("GET", undefined, { who: 1 }),
        data.data.id,
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await adapter.conversationGet(
        request("GET", undefined, { who: 0 }),
        data.data.id,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await adapter.conversationGet(
        request("GET", undefined, { who: 0 }),
        "bad",
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await adapter.conversationMessagesPost(
        request("POST", '{"content":"hello"}', {
          ...good,
          origin: "https://evil.test",
        }),
        data.data.id,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await adapter.conversationMessagesPost(
        request("POST", '{"content":"a","content":"b"}', good),
        data.data.id,
      )
    ).status,
    400,
  );
  const badOwner = {
    who: 1,
    origin: config.appUrl.origin,
    csrf: csrfToken(hash(tokens[1]), config),
    contentType: "application/json",
  };
  const previousKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "fixture-key";
  try {
    const denied = await adapter.conversationMessagesPost(
      request("POST", '{"content":"hello"}', badOwner),
      data.data.id,
    );
    assert.equal(denied.status, 404);
    assert.equal(denied.headers.get("cache-control"), "private, no-store");
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }

  await t.test(
    "message mutations reject missing or another session's proof before parsing JSON",
    async () => {
      for (const [options, status] of [
        [{ ...good, who: undefined }, 401],
        [{ ...good, origin: "" }, 403],
        [{ ...good, csrf: "" }, 403],
        [{ ...good, csrf: badOwner.csrf }, 403],
      ] as const) {
        const response = await adapter.conversationMessagesPost(
          request("POST", "{malformed", options),
          data.data.id,
        );
        assert.equal(response.status, status);
        assert.equal(
          response.headers.get("cache-control"),
          "private, no-store",
        );
      }
    },
  );

  await t.test(
    "message JSON cannot supply roles, configuration or duplicate escaped properties",
    async () => {
      const before = await admin.query(
        "SELECT count(*)::int AS count FROM public.chat_turns WHERE conversation_id=$1",
        [data.data.id],
      );
      const fetcher = t.mock.method(globalThis, "fetch", async () => {
        throw new Error("Unexpected provider call");
      });
      try {
        for (const [body, status] of [
          ["null", 400],
          ["[]", 400],
          ['{"content":42}', 400],
          ['{"content":"a","con\\u0074ent":"b"}', 400],
          ['{"content":"a","role":"staff"}', 400],
          ['{"content":"a","model":"unapproved"}', 400],
          ["{}", 422],
          ['{"history":"forged"}', 422],
          ['{"content":"\\u0000"}', 422],
        ] as const) {
          const response = await adapter.conversationMessagesPost(
            request("POST", body, good),
            data.data.id,
          );
          assert.equal(response.status, status, body);
          assert.equal(
            response.headers.get("cache-control"),
            "private, no-store",
          );
        }
        assert.equal(fetcher.mock.callCount(), 0);
        const after = await admin.query(
          "SELECT count(*)::int AS count FROM public.chat_turns WHERE conversation_id=$1",
          [data.data.id],
        );
        assert.deepEqual(after.rows, before.rows);
      } finally {
        fetcher.mock.restore();
      }
    },
  );

  await t.test(
    "conversation pagination rejects duplicate, empty and malformed cursors",
    async () => {
      for (const query of [
        "?cursor=",
        "?cursor=first&cursor=second",
        "?cursor=invalid",
      ]) {
        const original = request("GET", undefined, { who: 0 });
        const response = await adapter.conversationsGet(
          new NextRequest(`${config.appUrl.origin}/api/conversations${query}`, {
            headers: original.headers,
          }),
        );
        assert.equal(response.status, 400);
        assert.equal(
          response.headers.get("cache-control"),
          "private, no-store",
        );
      }
    },
  );
});
