import { z } from "zod";
import { agentCredential, agentEnrollmentInput, agentJobSchema } from "@ispeachy/contracts";
import { boundedText, ExecutionError } from "@ispeachy/probes";

const metadata = {
  protocolVersion: 1 as const,
  version: "0.7.0",
  capabilities: ["http", "http-json", "tcp", "dns", "tls", "websocket"],
};
const enrollmentResponse = z.object({
  id: z.string().uuid(),
  credential: agentCredential,
  protocolVersion: z.literal(1),
  heartbeatIntervalSeconds: z.literal(30),
});
const pollResponse = z
  .object({
    items: z.array(agentJobSchema).max(5),
    pollIntervalSeconds: z.literal(5),
    serverTime: z.number().int().nonnegative(),
  })
  .refine((v) => new Set(v.items.map((j) => j.jobId)).size === v.items.length, "Duplicate jobs");
const acknowledged = z.object({ ok: z.literal(true) });

export class AgentError extends Error {
  constructor(
    readonly kind: "connection" | "protocol" | "http",
    readonly status = 0,
    readonly retryAfterMs = 0,
  ) {
    super(kind === "http" ? `Agent API returned HTTP ${status}` : `Agent API ${kind} failure`);
  }
  get fatal() {
    return (
      this.kind === "protocol" ||
      (this.status >= 400 && this.status < 500 && ![409, 429].includes(this.status))
    );
  }
}

export function serverOrigin(value: string, allowHttpLoopback = false) {
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      (url.protocol !== "https:" && !(allowHttpLoopback && local && url.protocol === "http:"))
    )
      throw new Error();
    return url.origin;
  } catch {
    throw new Error(
      "Set an HTTPS AGENT_SERVER_URL origin (HTTP loopback requires explicit development opt-in)",
    );
  }
}

export class AgentClient {
  readonly server: string;
  constructor(
    server: string,
    private readonly fetcher: typeof fetch = fetch,
    allowHttpLoopback = false,
    readonly icmpEnabled = false,
  ) {
    this.server = serverOrigin(server, allowHttpLoopback);
  }

  get capabilities() {
    return [...metadata.capabilities, ...(this.icmpEnabled ? ["icmp"] : [])];
  }
  private get metadata() {
    return { ...metadata, capabilities: this.capabilities };
  }

  private async request(
    path: string,
    body: unknown,
    credential: string | undefined,
    signal: AbortSignal,
  ) {
    let response: Response;
    const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
    try {
      response = await this.fetcher(this.server + path, {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        headers: {
          "content-type": "application/json",
          ...(credential ? { authorization: `Bearer ${credential}` } : {}),
        },
        body: JSON.stringify(body),
        signal: requestSignal,
      });
    } catch {
      signal.throwIfAborted();
      throw new AgentError("connection");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const retry = response.headers.get("retry-after");
      const milliseconds =
        retry && /^\d+$/.test(retry)
          ? Number(retry) * 1000
          : retry
            ? Date.parse(retry) - Date.now()
            : 0;
      throw new AgentError(
        "http",
        response.status,
        Number.isFinite(milliseconds) ? Math.max(0, Math.min(60000, milliseconds)) : 0,
      );
    }
    try {
      return JSON.parse(await boundedText(response, 393216)) as unknown;
    } catch (error) {
      signal.throwIfAborted();
      throw new AgentError(
        error instanceof SyntaxError || error instanceof ExecutionError ? "protocol" : "connection",
      );
    }
  }

  async enroll(token: string, signal: AbortSignal) {
    const input = agentEnrollmentInput.safeParse({ token, ...this.metadata });
    if (!input.success) throw new Error("Invalid enrollment token");
    try {
      return enrollmentResponse.parse(
        await this.request("/api/agent/enroll", input.data, undefined, signal),
      );
    } catch (error) {
      if (error instanceof z.ZodError) throw new AgentError("protocol");
      throw error;
    }
  }

  async heartbeat(credential: string, signal: AbortSignal) {
    try {
      acknowledged.parse(
        await this.request("/api/agent/heartbeat", this.metadata, credential, signal),
      );
    } catch (error) {
      if (error instanceof z.ZodError) throw new AgentError("protocol");
      throw error;
    }
  }

  async poll(credential: string, signal: AbortSignal) {
    const started = performance.now();
    try {
      const data = pollResponse.parse(
        await this.request("/api/agent/jobs/poll", {}, credential, signal),
      );
      return { ...data, receivedAt: performance.now(), roundTripMs: performance.now() - started };
    } catch (error) {
      if (error instanceof z.ZodError) throw new AgentError("protocol");
      throw error;
    }
  }

  async submit(credential: string, body: unknown, signal: AbortSignal) {
    try {
      acknowledged.parse(await this.request("/api/agent/results", body, credential, signal));
    } catch (error) {
      if (error instanceof z.ZodError) throw new AgentError("protocol");
      throw error;
    }
  }
}
