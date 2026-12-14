// Loaded only by Playwright's local web server process.
const { existsSync } = process.getBuiltinModule("node:fs");
const { join } = process.getBuiltinModule("node:path");

const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init = {}) => {
  const url =
    typeof input === "string" || input instanceof URL
      ? String(input)
      : input.url;
  const logout =
    /^https?:\/\/[^/]+\/admin\/realms\/[^/]+\/users\/([\da-f-]{36})\/logout$/i.exec(
      url,
    );
  const root = process.env.DOAN2_E2E_STORAGE_ROOT;
  if (
    root &&
    logout &&
    init.method === "POST" &&
    existsSync(join(root, `keycloak-logout-${logout[1]}.unavailable`))
  ) {
    return Promise.resolve(new Response(null, { status: 503 }));
  }
  const match = url.match(
    /^https:\/\/(api\.shopaikey\.com|api\.openai\.com)(\/.*)$/,
  );
  if (!match) return originalFetch(input, init);
  const headers = new Headers(
    init.headers || (input instanceof Request ? input.headers : undefined),
  );
  headers.set("authorization", "Bearer fixture-key");
  return originalFetch(`http://127.0.0.1:11435${match[2]}`, {
    ...init,
    headers,
  });
};
