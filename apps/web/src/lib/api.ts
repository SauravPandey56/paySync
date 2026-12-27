export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly fields: Record<string, string> = {}) {
    super(message);
  }
}

interface Options { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; csv?: File; workspaceId?: string | null }

export async function request(path: string, { method = "GET", body, csv, workspaceId }: Options = {}): Promise<Response> {
  const response = await fetch(`/api/v1${path}`, {
    method, credentials: "same-origin", body: csv ?? (body === undefined ? null : JSON.stringify(body)),
    headers: { ...(csv ? { "content-type": "text/csv" } : body !== undefined && { "content-type": "application/json" }), ...(workspaceId && { "x-workspace-id": workspaceId }) },
  }).catch(() => { throw new ApiError(0, "offline", "Could not reach PaySync. Check your connection and try again"); });
  if (response.ok) return response;
  const payload = (await response.json().catch(() => null)) as { error?: { code: string; message: string; fields?: Record<string, string> } } | null;
  throw new ApiError(response.status, payload?.error?.code ?? "unavailable", payload?.error?.message ?? "PaySync is not responding. Try again in a moment", payload?.error?.fields);
}

export async function api<T = void>(path: string, options?: Options): Promise<T> {
  const response = await request(path, options);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

/** Downloads through fetch, because a plain link cannot send the workspace header. */
export async function download(path: string, filename: string, workspaceId: string): Promise<void> {
  const url = URL.createObjectURL(await (await request(path, { workspaceId })).blob());
  const link = Object.assign(document.createElement("a"), { href: url, download: filename });
  link.click();
  URL.revokeObjectURL(url);
}

export const toQuery = (params: Record<string, string | number | null | undefined>) => {
  const query = new URLSearchParams(Object.entries(params).flatMap(([key, value]) => (value === null || value === undefined || value === "" ? [] : [[key, String(value)]])));
  return query.size > 0 ? `?${query}` : "";
};
