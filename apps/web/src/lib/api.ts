const API_BASE_URL = (
  process.env["NEXT_PUBLIC_API_BASE_URL"] ?? "http://localhost:3001"
).replace(/\/$/u, "");

export function apiUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}

interface ApiEnvelope<Data> {
  readonly data: Data;
}

interface ErrorEnvelope {
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
    readonly requestId?: string;
  };
}

export class ApiError extends Error {
  public constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly requestId: string | null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function apiRequest<Data>(
  path: string,
  init: RequestInit = {},
): Promise<Data> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const response = await fetch(apiUrl(path), {
    ...init,
    cache: "no-store",
    credentials: "include",
    headers,
  });
  if (!response.ok) {
    let body: ErrorEnvelope = {};
    try {
      body = (await response.json()) as ErrorEnvelope;
    } catch {
      // A non-JSON proxy response is represented by the generic status message below.
    }
    throw new ApiError(
      body.error?.message ?? `Request failed (${String(response.status)})`,
      response.status,
      body.error?.code ?? "REQUEST_FAILED",
      body.error?.requestId ?? response.headers.get("x-request-id"),
    );
  }
  if (response.status === 204) {
    return undefined as Data;
  }
  const envelope = (await response.json()) as ApiEnvelope<Data>;
  return envelope.data;
}

export function workspacePath(workspaceId: string, resource: string): string {
  return `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/${resource}`;
}

export function createIdempotencyKey(operation: string): string {
  return `${operation}:${crypto.randomUUID()}`;
}
