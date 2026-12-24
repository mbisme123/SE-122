import "server-only";
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import {
  authorizationRequest,
  beginAuthentication,
  completeAuthentication,
  consumeAuthentication,
  csrfToken,
  getCurrentUser,
  isOidcDependencyError,
  readAuthConfig,
  resolveSession,
  revokeSession,
  validCsrf,
  verifyCallback,
} from "./composition/identity.ts";

export const SESSION_COOKIE = "doan2_session";
const PENDING_COOKIE = "doan2_pending";
const noStore = { "Cache-Control": "private, no-store" };

function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: noStore });
}
function error(status: number, code: string, message: string) {
  return json({ error: { code, message }, requestId: randomUUID() }, status);
}
function unavailable() {
  return error(
    503,
    "AUTH_UNAVAILABLE",
    "Chưa thể kết nối. Vui lòng thử lại sau.",
  );
}
function cookie(
  response: NextResponse,
  name: string,
  token: string,
  expires: Date,
  secure: boolean,
) {
  response.cookies.set(name, token, {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    expires,
  });
}
function clear(response: NextResponse, name: string, secure: boolean) {
  cookie(response, name, "", new Date(0), secure);
}

export async function login(request: NextRequest) {
  try {
    const config = readAuthConfig();
    const started = await authorizationRequest(config);
    const previous = request.cookies.get(PENDING_COOKIE)?.value;
    if (previous) await revokeSession(previous);
    const pending = await beginAuthentication(started.request, new Date());
    const response = NextResponse.redirect(started.url, {
      status: 302,
      headers: noStore,
    });
    cookie(
      response,
      PENDING_COOKIE,
      pending.token,
      pending.expiresAt,
      config.appUrl.protocol === "https:",
    );
    return response;
  } catch {
    return unavailable();
  }
}

export async function callback(request: NextRequest) {
  let secure = false;
  let response: NextResponse;
  const pendingToken = request.cookies.get(PENDING_COOKIE)?.value ?? "";
  try {
    const config = readAuthConfig();
    secure = config.appUrl.protocol === "https:";
    const pending = await consumeAuthentication(pendingToken, new Date());
    if (!pending)
      response = error(
        400,
        "LOGIN_FAILED",
        "Đăng nhập không thành công. Vui lòng quay lại tài khoản và thử lại.",
      );
    else {
      // Only query parameters are taken from the request; redirect trust comes from configuration.
      const url = new URL(config.callbackUrl);
      url.search = request.nextUrl.search;
      const identity = await verifyCallback(config, url, pending);
      const old = request.cookies.get(SESSION_COOKIE)?.value;
      if (old) await revokeSession(old);
      const session = await completeAuthentication(
        pendingToken,
        identity,
        new Date(),
      );
      response = NextResponse.redirect(new URL("/account", config.appUrl), {
        status: 302,
        headers: noStore,
      });
      cookie(
        response,
        SESSION_COOKIE,
        session.token,
        session.expiresAt,
        secure,
      );
    }
  } catch (cause) {
    const code =
      cause && typeof cause === "object" && "code" in cause
        ? String(cause.code)
        : "";
    response = isOidcDependencyError(cause)
      ? unavailable()
      : code.startsWith("OAUTH_") ||
          code.startsWith("OIDC_") ||
          (cause instanceof Error &&
            [
              "Invalid callback",
              "Invalid authentication claim",
              "Inactive identity",
            ].includes(cause.message))
        ? error(
            400,
            "LOGIN_FAILED",
            "Đăng nhập không thành công. Vui lòng quay lại tài khoản và thử lại.",
          )
        : unavailable();
  }
  if (response.status !== 302) {
    try {
      await revokeSession(pendingToken);
    } catch {
      response = unavailable();
    }
  }
  clear(response, PENDING_COOKIE, secure);
  return response;
}

export async function readAccount(token: string) {
  const ctx = await resolveSession(token, new Date());
  if (!ctx) return null;
  const user = await getCurrentUser(ctx);
  return {
    data: {
      ...user,
      csrfToken: csrfToken(ctx.sessionBindingHash, readAuthConfig()),
    },
    requestId: ctx.requestId,
  };
}

export async function me(request: NextRequest) {
  try {
    const account = await readAccount(
      request.cookies.get(SESSION_COOKIE)?.value ?? "",
    );
    if (!account)
      return error(
        401,
        "UNAUTHENTICATED",
        "Bạn chưa đăng nhập hoặc phiên đã hết hạn.",
      );
    return json(account);
  } catch {
    return unavailable();
  }
}

export async function logout(request: NextRequest) {
  try {
    const config = readAuthConfig();
    if (request.headers.get("origin") !== config.appUrl.origin)
      return error(
        403,
        "FORBIDDEN",
        "Không thể đăng xuất. Vui lòng thử lại từ trang tài khoản.",
      );
    const token = request.cookies.get(SESSION_COOKIE)?.value ?? "";
    const ctx = await resolveSession(token, new Date());
    if (
      ctx &&
      !validCsrf(
        ctx.sessionBindingHash,
        request.headers.get("x-csrf-token") ?? "",
        config,
      )
    )
      return error(
        403,
        "FORBIDDEN",
        "Không thể đăng xuất. Vui lòng tải lại trang và thử lại.",
      );
    await revokeSession(token);
    const pending = request.cookies.get(PENDING_COOKIE)?.value;
    if (pending) await revokeSession(pending);
    const response = json({
      data: { loggedOut: true },
      requestId: randomUUID(),
    });
    clear(response, SESSION_COOKIE, config.appUrl.protocol === "https:");
    clear(response, PENDING_COOKIE, config.appUrl.protocol === "https:");
    return response;
  } catch {
    return unavailable();
  }
}
