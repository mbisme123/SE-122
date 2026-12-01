// Loaded only by Playwright's local web server process.
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init = {}) => {
  const url =
    typeof input === "string" || input instanceof URL
      ? String(input)
      : input.url;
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
