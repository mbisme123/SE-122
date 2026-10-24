// Test process only: this provider is never mounted in the application.
import { createServer } from "node:http";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import type { OidcRequest } from "../../src/contracts/identity.ts";

export async function testProvider() {
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const codes = new Map<string, { request: OidcRequest; failure?: string }>();
  let issuer = "";
  let failedEndpoint = "";
  let tokenGate: { entered: () => void; wait: Promise<void> } | undefined;
  const server = createServer(async (req, res) => {
    res.setHeader("content-type", "application/json");
    if (req.url === failedEndpoint) {
      res.statusCode = 503;
      return res.end(JSON.stringify({ error: "temporarily_unavailable" }));
    }
    if (req.url === "/.well-known/openid-configuration")
      return res.end(
        JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
          token_endpoint_auth_methods_supported: ["none"],
          code_challenge_methods_supported: ["S256"],
        }),
      );
    if (req.url === "/jwks")
      return res.end(
        JSON.stringify({
          keys: [
            {
              ...keys.publicKey.export({ format: "jwk" }),
              kid: "test",
              alg: "RS256",
              use: "sig",
            },
          ],
        }),
      );
    if (req.url !== "/token") {
      res.statusCode = 404;
      return res.end("{}");
    }
    let body = "";
    for await (const chunk of req) body += String(chunk);
    const params = new URLSearchParams(body);
    const code = params.get("code") ?? "";
    const value = codes.get(code);
    codes.delete(code);
    if (
      !value ||
      value.failure === "pkce" ||
      params.get("code_verifier") !== value.request.codeVerifier
    ) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: "invalid_grant" }));
    }
    const { request, failure } = value;
    if (tokenGate) {
      const gate = tokenGate;
      tokenGate = undefined;
      gate.entered();
      await gate.wait;
    }
    const payload = {
      iss: failure === "issuer" ? "https://wrong.example" : issuer,
      sub: "fake-student",
      aud: failure === "audience" ? "wrong" : "doan2-web",
      ...(failure === "missing-nonce"
        ? {}
        : { nonce: failure === "nonce" ? "wrong" : request.nonce }),
      name: "Học sinh giả lập",
      role: "staff",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 60,
    };
    const input = [{ alg: "RS256", kid: "test" }, payload]
      .map((v) => Buffer.from(JSON.stringify(v)).toString("base64url"))
      .join(".");
    const jwt = `${input}.${sign("RSA-SHA256", Buffer.from(input), failure === "signature" ? other.privateKey : keys.privateKey).toString("base64url")}`;
    res.end(
      JSON.stringify({
        access_token: "test-only",
        token_type: "Bearer",
        ...(failure === "missing-id-token" ? {} : { id_token: jwt }),
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No test listener");
  issuer = `http://127.0.0.1:${address.port}`;
  return {
    issuer,
    failEndpoint(path: string) {
      failedEndpoint = path;
    },
    pauseTokenExchange() {
      let release!: () => void;
      let entered!: () => void;
      const reached = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      tokenGate = { entered, wait };
      return { reached, release };
    },
    callback(callbackUrl: string, request: OidcRequest, failure?: string) {
      const code = randomUUID();
      codes.set(code, { request, failure });
      const url = new URL(callbackUrl);
      url.searchParams.set("code", code);
      if (failure !== "missing-state")
        url.searchParams.set(
          "state",
          failure === "state" ? "wrong" : request.state,
        );
      return url;
    },
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}
