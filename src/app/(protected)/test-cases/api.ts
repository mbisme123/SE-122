export class ApiError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export async function api<T>(
  csrf: string,
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const form = body instanceof FormData;
  let response: Response;
  try {
    response = await fetch(`/api/test-generation/runs${path}`, {
      method,
      headers: {
        "x-csrf-token": csrf,
        ...(body !== undefined && !form
          ? { "content-type": "application/json" }
          : {}),
      },
      body: body === undefined ? undefined : form ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("NETWORK", "Mất kết nối tới máy chủ. Hãy thử lại.");
  }
  const payload = (await response.json().catch(() => null)) as {
    data?: T;
    error?: { code: string; message: string };
  } | null;
  if (!response.ok || !payload)
    throw new ApiError(
      payload?.error?.code ?? "UNKNOWN",
      payload?.error?.message ?? "Không thể xử lý yêu cầu.",
    );
  return payload.data as T;
}
