// Loaded only by Playwright's local web server process.
const originalFetch = globalThis.fetch;
globalThis.fetch = (input, init = {}) => {
  const url =
    typeof input === "string" || input instanceof URL
      ? String(input)
      : input.url;
  if (!url.startsWith("https://generativelanguage.googleapis.com/"))
    return originalFetch(input, init);
  const headers = new Headers(
    init.headers || (input instanceof Request ? input.headers : undefined),
  );
  headers.set("x-goog-api-key", "fixture-key");
  return originalFetch(
    url.replace(
      "https://generativelanguage.googleapis.com",
      "http://127.0.0.1:11435",
    ),
    { ...init, headers },
  );
};
