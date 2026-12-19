import { CLIENT_PROTOCOL_HEADERS } from "../../contracts/client-headers.js";
export { CLIENT_PROTOCOL_HEADERS };

// Keep cancellation and success notifications with the caller.
export async function requestJSON(path: string, options: RequestInit = {}, fallback?: string) {
  const headers = new Headers(options.headers);
  for (const [name, value] of Object.entries(CLIENT_PROTOCOL_HEADERS))
    headers.set(name, value);
  const r = await fetch(path, {
    credentials: "same-origin",
    ...options,
    headers,
  });
  let v;
  try {
    v = await r.json();
  } catch {
    throw new Error("暂时无法连接，请刷新重试");
  }
  if (!r.ok)
    throw new Error(
      !fallback && r.status === 401
        ? "登录已过期，请刷新页面重新连接"
        : v.error || fallback || "操作失败",
    );
  return v;
}

export function managementRequest(path: string, method: string, body?: unknown, profile = false) {
  return requestJSON(path, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
    ...(profile ? { cache: "no-store" as const } : {}),
  }, profile ? "Profile request failed" : "Request failed");
}
