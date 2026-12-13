// Vite/TanStack can supply a Request from another fetch implementation.
// Normalize at the API boundary so middleware can safely clone it with the
// host runtime's Request constructor (notably streamed/empty DELETE bodies).
export function normalizeApiRequest(request: Request): Request {
  const init: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers: request.headers,
    signal: request.signal,
  };
  if (request.body && !["GET", "HEAD"].includes(request.method)) {
    init.body = request.body;
    init.duplex = "half";
  }
  return new Request(request.url, init);
}
