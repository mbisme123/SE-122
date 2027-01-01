import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { NextRequest } from "next/server.js";
import { Pool } from "pg";
import { provisionLab, validateLabUrls } from "../../scripts/provision-lab.ts";
import {
  csrfToken,
  readAuthConfig,
} from "../../src/modules/identity/infrastructure/auth-config.ts";
import { readZip } from "../../src/modules/test-generation/infrastructure/safe-zip.ts";
import { closePool } from "../../src/server/db/pool.ts";
import { createFakeAi } from "../fixtures/testgen/fake-ai.ts";
import { makePdf } from "../fixtures/testgen/pdf.ts";

registerHooks({
  resolve(specifier, context, next) {
    return next(
      specifier === "next/server" ? "next/server.js" : specifier,
      context,
    );
  },
});
const adapter =
  await import("../../src/server/test-generation-next-adapter.ts");

test("route sinh test case: quyền, CSRF, giới hạn và trọn luồng", async (t) => {
  const adminUrl = process.env.TEST_MIGRATION_DATABASE_URL!;
  const runtimeUrl = process.env.TEST_DATABASE_URL!;
  validateLabUrls(adminUrl, runtimeUrl, "doan2_identity_test");
  process.env.DATABASE_URL = runtimeUrl;
  await provisionLab(adminUrl, runtimeUrl);
  const admin = new Pool({ connectionString: adminUrl });
  const issuer = `https://testgen-route.invalid/${randomUUID()}`;
  const hash = (value: string) =>
    createHash("sha256").update(value).digest("hex");
  const now = new Date();
  const sessions: string[] = [];
  for (const role of ["teacher", "staff", "student"]) {
    const user = await admin.query<{ id: string }>(
      "INSERT INTO public.users (issuer,subject,display_name,role,created_at) VALUES ($1,$2,$2,$2,$3) RETURNING id",
      [issuer, role, now],
    );
    const token = randomBytes(32).toString("base64url");
    sessions.push(token);
    await admin.query(
      "INSERT INTO public.auth_sessions (token_hash,status,user_id,oidc_request,created_at,last_seen_at,expires_at,handshake_hash,auth_claimed) VALUES ($1,'authenticated',$2,NULL,$3,$3,$4,NULL,false)",
      [hash(token), user.rows[0]!.id, now, new Date(now.getTime() + 3600000)],
    );
  }
  t.after(async () => {
    const users = "(SELECT id FROM public.users WHERE issuer=$1)";
    await admin.query(
      `DELETE FROM public.testgen_runs WHERE owner_id IN ${users}`,
      [issuer],
    );
    await admin.query(
      `DELETE FROM public.auth_sessions WHERE user_id IN ${users}`,
      [issuer],
    );
    await admin.query("DELETE FROM public.users WHERE issuer=$1", [issuer]);
    await closePool();
    await admin.end();
  });

  const config = readAuthConfig();
  // Counted on a day long past, so other tests and servers are not affected.
  const services = {
    profile: "B3" as const,
    ai: () => createFakeAi(),
    dailyLimit: 100_000,
    now: () => new Date(Date.now() - 8_000 * 86_400_000),
  };
  const request = (
    method: string,
    body?: BodyInit,
    options: {
      who?: number | null;
      origin?: string;
      csrf?: string;
      type?: string;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const who = options.who === undefined ? 0 : options.who;
    const headers: Record<string, string> = {
      origin: options.origin ?? config.appUrl.origin,
      ...options.headers,
    };
    if (who !== null) {
      headers.cookie = `doan2_session=${sessions[who]}`;
      headers["x-csrf-token"] =
        options.csrf ?? csrfToken(hash(sessions[who]!), config);
    }
    if (options.type) headers["content-type"] = options.type;
    return new NextRequest(`${config.appUrl.origin}/api/test-generation/runs`, {
      method,
      headers,
      body,
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1]);
  };
  const json = (value: unknown) =>
    request("POST", JSON.stringify(value), { type: "application/json" });
  const form = (entries: [string, string, string][]) => {
    const data = new FormData();
    for (const [field, name, text] of entries)
      data.append(field, new File([text], name));
    return data;
  };
  const srs = readFileSync("tests/fixtures/testgen/srs-thu-vien.md", "utf8");
  const rules = readFileSync(
    "tests/fixtures/testgen/rules-thu-vien.md",
    "utf8",
  );
  const good = (): [string, string, string][] => [
    ["source", "srs.md", srs],
    ["rules", "rules.md", rules],
  ];
  const upload = (entries = good(), options = {}) =>
    adapter.runsPost(request("POST", form(entries), options), services);
  const code = async (response: Response) => {
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    return [response.status, (await response.json()).error?.code];
  };

  assert.deepEqual(await code(await upload(good(), { who: null })), [
    401,
    "UNAUTHENTICATED",
  ]);
  for (const options of [
    { who: 2 },
    { origin: "https://evil.test" },
    { csrf: "bad" },
  ])
    assert.deepEqual(await code(await upload(good(), options)), [
      403,
      "FORBIDDEN",
    ]);
  assert.equal(
    (await adapter.runsGet(request("GET", undefined, { who: 2 }))).status,
    403,
  );

  let pulled = 0;
  const huge = new ReadableStream({
    pull(controller) {
      pulled++;
      controller.enqueue(new Uint8Array(1024 * 1024));
      if (pulled > 100) controller.close();
    },
  });
  assert.deepEqual(
    await code(
      await adapter.runsPost(
        request("POST", huge, { type: "multipart/form-data; boundary=x" }),
      ),
    ),
    [413, "FILE_TOO_LARGE"],
  );
  assert.ok(pulled < 20);

  for (const entries of [
    [...good(), ["extra", "a.md", "a"] as [string, string, string]],
    [...good(), good()[0]!],
    [good()[0]!],
  ])
    assert.deepEqual(await code(await upload(entries)), [422, "INVALID_INPUT"]);
  assert.deepEqual(
    await code(await upload([["source", "a.exe", "x"], good()[1]!])),
    [422, "UNSUPPORTED_FILE"],
  );
  const binary = new FormData();
  binary.append("source", new File([new Uint8Array([0xff, 0xfe])], "a.md"));
  binary.append("rules", new File([rules], "r.md"));
  const bad = await adapter.runsPost(request("POST", binary), services);
  assert.deepEqual(await code(bad), [422, "UNSUPPORTED_FILE"]);
  const secret = "CHUOI-KHONG-DUOC-LO";
  const failed = await upload([
    ["source", "a.md", secret],
    ["rules", "r.md", "# chỉ tiêu đề"],
  ]);
  assert.equal(failed.status, 422);
  assert.ok(!(await failed.text()).includes(secret));

  const created = await upload();
  assert.equal(created.status, 201);
  let run = (await created.json()).data;
  const id: string = run.id;
  const data = async (response: Response) => {
    const body = await response.json();
    assert.ok(response.ok, JSON.stringify(body));
    return body.data;
  };

  for (const other of [id, "abc"])
    assert.equal(
      (await adapter.runGet(request("GET", undefined, { who: 1 }), other))
        .status,
      404,
    );
  assert.deepEqual(
    await code(
      await adapter.extractionPost(
        json({
          expectedRevision: 9,
          pdfReviewed: false,
          segmentRefs: ["S001"],
        }),
        id,
        services,
      ),
    ),
    [409, "REVISION_CONFLICT"],
  );
  assert.deepEqual(
    await code(await adapter.generationPost(json({ expectedRevision: 1 }), id)),
    [409, "INVALID_STATE"],
  );
  assert.deepEqual(
    await code(
      await adapter.generationPost(
        request("POST", '{"expectedRevision":1,"expectedRevision":1}', {
          type: "application/json",
        }),
        id,
      ),
    ),
    [422, "INVALID_INPUT"],
  );

  const whole = {
    expectedRevision: 1,
    segmentRefs: run.segments.map((s: { ref: string }) => s.ref),
  };
  // The field may be left out, but is never anything but true or false.
  for (const extra of [
    { pdfReviewed: "true" },
    { pdfReviewed: null },
    { pdfReviewed: 1 },
    { other: true },
  ])
    assert.deepEqual(
      await code(
        await adapter.extractionPost(
          json({ ...whole, ...extra }),
          id,
          services,
        ),
      ),
      [422, "INVALID_INPUT"],
    );
  // A page opened before the field existed still works without a PDF.
  run = await data(await adapter.extractionPost(json(whole), id, services));
  const drive = async () => {
    for (let i = 0; i < 40; i++) {
      const step = await data(
        await adapter.stepPost(request("POST"), id, services),
      );
      if (step.stop) return;
    }
    assert.fail("run did not stop");
  };
  await drive();
  run = await data(await adapter.runGet(request("GET"), id));
  assert.equal(run.status, "reviewing");
  run = await data(
    await adapter.requirementsPatch(
      request(
        "PATCH",
        JSON.stringify({
          expectedRevision: run.progress.revision,
          items: [
            {
              code: "YC-001",
              module: "Mượn sách",
              statement: "Đã sửa",
              selected: true,
            },
          ],
        }),
        { type: "application/json" },
      ),
      id,
      services,
    ),
  );
  assert.equal(run.requirements[0].statement, "Đã sửa");
  await data(
    await adapter.generationPost(
      json({ expectedRevision: run.progress.revision }),
      id,
      services,
    ),
  );
  await drive();
  run = await data(await adapter.runGet(request("GET"), id));
  assert.equal(run.status, "completed");
  assert.ok(run.cases.length > 0);

  const target = run.cases[0];
  const change = {
    expectedRevision: run.progress.revision,
    title: "Đã sửa tay",
    preconditions: target.preconditions,
    steps: target.steps,
    testData: target.testData,
    expected: target.expected,
    note: target.ownNote,
    technique: target.technique,
  };
  const patch = (body: unknown, options = {}, who = id) =>
    adapter.casePatch(
      request("PATCH", JSON.stringify(body), {
        type: "application/json",
        ...options,
      }),
      who,
      target.id,
      services,
    );
  const drop = (body: unknown, options = {}) =>
    adapter.caseDelete(
      request("DELETE", JSON.stringify(body), {
        type: "application/json",
        ...options,
      }),
      id,
      target.id,
      services,
    );
  for (const options of [
    { who: 2 },
    { origin: "https://evil.test" },
    { csrf: "bad" },
  ]) {
    assert.deepEqual(await code(await patch(change, options)), [
      403,
      "FORBIDDEN",
    ]);
    assert.deepEqual(
      await code(
        await drop({ expectedRevision: run.progress.revision }, options),
      ),
      [403, "FORBIDDEN"],
    );
  }
  assert.deepEqual(await code(await patch(change, { who: 1 })), [
    404,
    "NOT_FOUND",
  ]);
  for (const body of [
    { ...change, code: "TC-999" },
    { ...change, steps: "Bấm" },
    { ...change, title: 1 },
    { ...change, title: "" },
  ])
    assert.deepEqual(await code(await patch(body)), [422, "INVALID_INPUT"]);
  run = await data(await patch(change));
  assert.equal(run.cases[0].title, "Đã sửa tay");
  assert.equal(run.cases[0].edited, true);
  assert.deepEqual(await code(await patch(change)), [409, "REVISION_CONFLICT"]);
  const before = run.cases.length;
  run = await data(await drop({ expectedRevision: run.progress.revision }));
  assert.equal(run.cases.length, before - 1);
  assert.ok(run.cases.length > 0);

  const limited = await adapter.stepPost(request("POST"), id, services);
  assert.equal((await data(limited)).state, "finished");
  const sheet = await adapter.exportGet(request("GET"), id);
  assert.equal(sheet.status, 200);
  assert.match(
    sheet.headers.get("content-disposition")!,
    /^attachment; filename="test-case-srs\.xlsx"$/,
  );
  const book = readZip(new Uint8Array(await sheet.arrayBuffer()), {
    skip: () => null,
  });
  const first = new TextDecoder().decode(
    book.files.get("xl/worksheets/sheet1.xml"),
  );
  assert.ok(first.includes(run.cases[0].code) && first.includes("=1+1"));
  assert.ok(!first.includes("<f>"));
  assert.equal(
    (await adapter.exportGet(request("GET", undefined, { who: 1 }), id)).status,
    404,
  );
  const pdf = Buffer.from(
    makePdf([["UC-01 Login", "The user signs in."]]),
  ).toString("ascii");
  const held = await data(await upload([["source", "a.pdf", pdf], good()[1]!]));
  const send = {
    expectedRevision: 1,
    segmentRefs: held.segments.map((s: { ref: string }) => s.ref),
  };
  for (const extra of [{}, { pdfReviewed: false }])
    assert.deepEqual(
      await code(
        await adapter.extractionPost(
          json({ ...send, ...extra }),
          held.id,
          services,
        ),
      ),
      [422, "INVALID_INPUT"],
    );
  const waiting = await data(await adapter.runGet(request("GET"), held.id));
  assert.equal(waiting.status, "draft");
  assert.equal(waiting.progress.callsUsed, 0);
  const sent = await data(
    await adapter.extractionPost(
      json({ ...send, pdfReviewed: true }),
      held.id,
      services,
    ),
  );
  assert.equal(sent.status, "extracting");
  await data(await adapter.runDelete(request("DELETE"), held.id, services));

  const list = await data(await adapter.runsGet(request("GET")));
  assert.equal(list.length, 1);
  await data(await adapter.runDelete(request("DELETE"), id, services));
  assert.equal((await adapter.runGet(request("GET"), id)).status, 404);
});
