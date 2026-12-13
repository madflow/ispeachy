import { publicUrl, validateDns, ExecutionError, boundedText } from "./index";
export function cloudflareFetch(config: {
  mode?: string;
  url?: string;
  token?: string;
  onPolicyDuration?: (milliseconds: number) => void;
}): typeof fetch {
  return async (input, init) => {
    const target = publicUrl(input instanceof Request ? input.url : String(input));
    const mode = config.mode ?? (config.url ? "gateway" : "native");
    if (mode === "native") {
      if (config.url) throw new ExecutionError("Native egress cannot use gateway settings");
      // Best-effort screening for admin-trusted destinations, NOT connection-level
      // DNS pinning: fetch resolves again. See docs/operations.md for the threat model.
      const policyStarted = Date.now();
      try {
        await validateDns(target, fetch, init?.signal ?? undefined);
      } catch (error) {
        if (error instanceof ExecutionError) throw error;
        throw new ExecutionError("DNS policy lookup unavailable");
      } finally {
        config.onPolicyDuration?.(Date.now() - policyStarted);
      }
      // The caller handles redirects so every destination gets screened.
      return fetch(target, { ...init, redirect: "manual", cache: "no-store" });
    }
    if (mode !== "gateway" || !config.url || !config.token)
      throw new ExecutionError(
        "Gateway egress requires EGRESS_GATEWAY_URL and EGRESS_GATEWAY_TOKEN",
      );
    const gateway = new URL(config.url);
    if (gateway.protocol !== "https:" || gateway.username || gateway.password || !config.token)
      throw new ExecutionError("Invalid egress gateway configuration");
    const result = await fetch(gateway, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + config.token },
      body: JSON.stringify({
        url: target.href,
        method: init?.method ?? "GET",
        headers: Object.fromEntries(new Headers(init?.headers)),
        body: init?.body ?? null,
      }),
      redirect: "error",
      cache: "no-store",
      signal: init?.signal ?? AbortSignal.timeout(10000),
    }).catch(() => {
      throw new ExecutionError("Egress gateway unavailable");
    });
    if (!result.ok) throw new ExecutionError("Egress gateway unavailable");
    const data = await (async () => {
      try {
        return JSON.parse(await boundedText(result, 1048576)) as {
          status: number;
          headers: Record<string, string>;
          body: string;
          error?: string;
        };
      } catch {
        throw new ExecutionError("Invalid gateway response");
      }
    })();
    if (data.error === "connection") throw new Error("Target connection failed");
    if (data.error) throw new ExecutionError("Egress policy rejected destination");
    if (
      !Number.isInteger(data.status) ||
      data.status < 200 ||
      data.status > 599 ||
      typeof data.body !== "string" ||
      data.body.length > 262144 ||
      !data.headers ||
      typeof data.headers !== "object" ||
      Array.isArray(data.headers) ||
      !Object.values(data.headers).every((v) => typeof v === "string")
    )
      throw new ExecutionError("Invalid gateway response");
    return new Response([204, 205, 304].includes(data.status) ? null : data.body, {
      status: data.status,
      headers: data.headers,
    });
  };
}
