import { z } from "zod";
export { bulkGroupInput, bulkPauseInput } from "./bulk";
export { monitorDependenciesInput, type MonitorDependenciesView } from "./dependencies";
export { validationIssues, validationMessage, type ValidationIssue } from "./validation";
import { tlsResultSchema } from "./tls";
import { icmpResultSchema } from "./icmp";
export { summarizeIcmp, type IcmpResult } from "./icmp";
import { websocketText, websocketResultSchema } from "./websocket";
export { summarizeWebSocket, type WebSocketResult } from "./websocket";
import { jsonAssertionInput } from "./http-json";
export type { JsonAssertion } from "./http-json";
export { summarizeTls, type TlsResult } from "./tls";
import { dnsNameInput, dnsRecordInput, dnsResolverInput, validDnsExpected } from "./dns";

export const apiKeyScopes = ["monitors:read", "history:read", "incidents:read"] as const;
export const apiKeyInput = z.strictObject({
  name: z.string().trim().min(1).max(32),
  scopes: z.array(z.enum(apiKeyScopes)).min(1).max(apiKeyScopes.length),
  days: z.number().int().min(1).max(365),
});

function hasHttpProtocol(value: string) {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return true;
  } // The URL schema reports malformed URLs at the same field.
}
const tcpHost = z
  .string()
  .trim()
  .min(1)
  .max(253)
  .refine((value) => {
    if (/[\s/@?#\\%]/.test(value) || (value.startsWith("[") && !value.endsWith("]"))) return false;
    try {
      const host = value.includes(":") && !value.startsWith("[") ? `[${value}]` : value;
      const url = new URL(`http://${host}`);
      return (
        Boolean(url.hostname) && !url.port && !url.username && !url.password && url.pathname === "/"
      );
    } catch {
      return false;
    }
  }, "Enter a hostname or IP address without a URL, port or credentials");
export const monitorInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    type: z
      .enum(["http", "http-json", "push", "tcp", "dns", "tls", "websocket", "icmp"])
      .default("http"),
    wsMode: z.enum(["handshake", "message"]).default("handshake"),
    wsSend: websocketText.optional(),
    wsExpected: websocketText.default(""),
    wsMatch: z.enum(["equals", "contains"]).default("equals"),
    jsonAssertions: z.array(jsonAssertionInput).max(10).default([]),
    tlsWarnDays: z.number().int().min(0).max(3650).default(30),
    tlsFailDays: z.number().int().min(0).max(3650).default(7),
    dnsName: dnsNameInput.optional(),
    dnsRecord: dnsRecordInput.default("A"),
    resolver: dnsResolverInput.default("1.1.1.1"),
    expectedAnswers: z.array(z.string().max(1024)).max(20).default([]),
    dnsMatch: z.enum(["contains", "exact"]).default("contains"),
    host: tcpHost.optional(),
    port: z.number().int().min(1).max(65535).optional(),
    url: z.string().url().max(2048).optional(),
    method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
    headers: z.record(z.string().max(100), z.string().max(2048)).default({}),
    body: z.string().max(16384).default(""),
    keyword: z.string().max(1024).default(""),
    invert: z.boolean().default(false),
    statusMin: z.number().int().min(100).max(599).default(200),
    statusMax: z.number().int().min(100).max(599).default(299),
    failureThreshold: z.number().int().min(1).max(10).default(2),
    recoveryThreshold: z.number().int().min(1).max(10).default(1),
    retryInterval: z.number().int().min(60).max(86400).optional(),
    interval: z.number().int().min(60).max(86400).default(60),
    timeout: z.number().int().min(1).max(10).default(5),
    grace: z.number().int().min(0).max(3600).default(30),
    tags: z.array(z.string().trim().min(1).max(30)).max(10).default([]),
    channelIds: z.array(z.string().uuid()).max(10).default([]),
  })
  .superRefine((v, c) => {
    if (v.retryInterval !== undefined && v.retryInterval > v.interval)
      c.addIssue({
        code: "custom",
        path: ["retryInterval"],
        message: "Retry interval cannot exceed the check interval",
      });
    if (v.type === "icmp") {
      if (!v.host)
        c.addIssue({
          code: "custom",
          path: ["host"],
          message: "ICMP monitors need a hostname or IP address",
        });
      if (v.port !== undefined)
        c.addIssue({ code: "custom", path: ["port"], message: "ICMP checks do not use a port" });
      if (v.url !== undefined)
        c.addIssue({ code: "custom", path: ["url"], message: "ICMP monitors use Host, not a URL" });
      for (const field of [
        "headers",
        "body",
        "keyword",
        "invert",
        "method",
        "statusMin",
        "statusMax",
      ] as const) {
        const unsupported =
          field === "headers"
            ? Object.keys(v.headers).length > 0
            : field === "method"
              ? v.method !== "GET"
              : field === "statusMin"
                ? v.statusMin !== 200
                : field === "statusMax"
                  ? v.statusMax !== 299
                  : Boolean(v[field]);
        if (unsupported)
          c.addIssue({
            code: "custom",
            path: [field],
            message: "ICMP checks do not support HTTP settings or inversion",
          });
      }
    }
    if (v.type === "websocket") {
      let valid = false;
      try {
        const url = new URL(v.url ?? "");
        valid =
          ["ws:", "wss:"].includes(url.protocol) &&
          Boolean(url.hostname) &&
          !url.username &&
          !url.password &&
          !v.url?.includes("#") &&
          (!url.port || Number(url.port) >= 1);
      } catch {
        /* URL field reports syntax too. */
      }
      if (!valid)
        c.addIssue({
          code: "custom",
          path: ["url"],
          message: "Enter a ws:// or wss:// URL without credentials or a fragment",
        });
      if (
        v.wsMode === "handshake" &&
        (v.wsSend !== undefined || v.wsExpected || v.wsMatch !== "equals")
      )
        c.addIssue({
          code: "custom",
          path: [v.wsSend !== undefined ? "wsSend" : v.wsExpected ? "wsExpected" : "wsMatch"],
          message: "Sending or asserting text requires WebSocket message mode",
        });
      if (v.wsMode === "message" && v.wsMatch === "contains" && !v.wsExpected)
        c.addIssue({
          code: "custom",
          path: ["wsExpected"],
          message: "Contains matching requires non-empty expected text",
        });
      for (const field of ["statusMin", "statusMax"] as const)
        if (v[field] !== (field === "statusMin" ? 200 : 299))
          c.addIssue({
            code: "custom",
            path: [field],
            message: "WebSocket checks do not support HTTP status assertions",
          });
      for (const field of ["headers", "body", "keyword", "invert", "method"] as const) {
        if (
          field === "headers"
            ? Object.keys(v.headers).length > 0
            : field === "method"
              ? v.method !== "GET"
              : Boolean(v[field])
        )
          c.addIssue({
            code: "custom",
            path: [field],
            message:
              "WebSocket checks do not support HTTP headers, bodies, keywords, methods or inversion",
          });
      }
    } else if (
      v.wsMode !== "handshake" ||
      v.wsSend !== undefined ||
      v.wsExpected ||
      v.wsMatch !== "equals"
    )
      c.addIssue({
        code: "custom",
        path: ["wsMode"],
        message: "WebSocket settings require the WebSocket monitor type",
      });
    if (v.type === "http-json") {
      if (!v.jsonAssertions.length)
        c.addIssue({
          code: "custom",
          path: ["jsonAssertions"],
          message: "Add at least one JSON assertion",
        });
      if (v.invert)
        c.addIssue({
          code: "custom",
          path: ["invert"],
          message: "Use notEquals/notExists instead of HTTP inversion for JSON monitors",
        });
    } else if (v.jsonAssertions.length)
      c.addIssue({
        code: "custom",
        path: ["jsonAssertions"],
        message: "JSON assertions require the HTTP JSON monitor type",
      });
    if (v.type === "dns") {
      if (!v.dnsName)
        c.addIssue({
          code: "custom",
          path: ["dnsName"],
          message: "DNS monitors need a question name",
        });
      if (v.invert)
        c.addIssue({
          code: "custom",
          path: ["invert"],
          message: "DNS does not support HTTP inversion",
        });
      v.expectedAnswers.forEach((answer, index) => {
        if (!validDnsExpected(v.dnsRecord, answer))
          c.addIssue({
            code: "custom",
            path: ["expectedAnswers", index],
            message: "Invalid expected answer for the selected DNS record type",
          });
      });
    }
    if (v.type === "tls" && v.tlsWarnDays < v.tlsFailDays)
      c.addIssue({
        code: "custom",
        path: ["tlsWarnDays"],
        message: "Warning threshold must be at least the failure threshold",
      });
    if (["tcp", "tls"].includes(v.type) && (!v.host || !v.port))
      c.addIssue({
        code: "custom",
        path: [!v.host ? "host" : "port"],
        message: "TCP/TLS monitors need a host and port",
      });
    if (["tcp", "tls"].includes(v.type) && v.invert)
      c.addIssue({
        code: "custom",
        path: ["invert"],
        message: "TCP/TLS does not support HTTP inversion",
      });
    if (["http", "http-json"].includes(v.type) && !v.url)
      c.addIssue({ code: "custom", path: ["url"], message: "HTTP monitors need a URL" });
    if (v.type !== "websocket" && v.url && !hasHttpProtocol(v.url))
      c.addIssue({ code: "custom", path: ["url"], message: "Only HTTP(S) is supported" });
    if (v.statusMin > v.statusMax)
      c.addIssue({
        code: "custom",
        path: ["statusMax"],
        message: "Minimum status must not exceed maximum status",
      });
  });
export type MonitorInput = z.infer<typeof monitorInput>;
// Assignment is persisted separately, never duplicated inside encrypted probe configuration.
export const monitorMutationInput = monitorInput.safeExtend({
  agentId: z.string().uuid().nullable().optional(),
});
export type Status = "pending" | "up" | "down" | "maintenance" | "stale";
export const observationSchema = z.object({
  tls: tlsResultSchema.optional(),
  websocket: websocketResultSchema.optional(),
  icmp: icmpResultSchema.optional(),
  ok: z.boolean(),
  latency: z.number().min(0).max(30000).nullable(),
  message: z.string().max(250),
  observedAt: z.number().int(),
  timing: z.object({ totalMs: z.number().min(0), policyMs: z.number().min(0) }).optional(),
});
export type Observation = z.infer<typeof observationSchema>;
export { validDnsExpected };
export function workerCapabilities(env: { EGRESS_MODE?: string; EGRESS_GATEWAY_URL?: string }) {
  const native = (env.EGRESS_MODE ?? (env.EGRESS_GATEWAY_URL ? "gateway" : "native")) === "native";
  return {
    applicationProtocols: native
      ? ["http", "http-json", "dns", "websocket", "tcp"]
      : ["http", "http-json"],
    nativeWorker: native,
  };
}

export function supportsExecutorConfig(
  config: MonitorInput,
  agentId: string | null,
  nativeWorker = false,
) {
  if (config.type === "tcp" && agentId === null && nativeWorker) return config.port !== 25;
  if (config.type === "websocket" && agentId === null && nativeWorker) {
    // Default WS/WSS ports only. Do not silently downgrade message assertions.
    return config.wsMode === "handshake" && !!config.url && !new URL(config.url).port;
  }
  return (
    config.type !== "dns" ||
    (config.resolver === "cloudflare-doh") === (agentId === null && nativeWorker)
  );
}

export function workerSupports(
  config: MonitorInput,
  env: Parameters<typeof workerCapabilities>[0],
) {
  const capabilities = workerCapabilities(env);
  return (
    capabilities.applicationProtocols.includes(config.type) &&
    supportsExecutorConfig(config, null, capabilities.nativeWorker)
  );
}

export const jobSchema = z.object({
  id: z.string().uuid(),
  slot: z.number().int(),
  expiresAt: z.number().int(),
  config: monitorInput,
});
export type ProbeJob = z.infer<typeof jobSchema>;
// Plain data across RPC: custom Error subclasses do not preserve their identity.
export const probeResultSchema = z.discriminatedUnion("success", [
  z.object({ success: z.literal(true), observation: observationSchema }),
  z.object({
    success: z.literal(false),
    error: z.object({ code: z.literal("EXECUTION"), message: z.string().min(1).max(250) }),
  }),
]);
export type ProbeResult = z.infer<typeof probeResultSchema>;

// Versioned agent contract. Capabilities declare support, not permission to run jobs.
const agentCapability = z.enum(["http", "http-json", "tcp", "dns", "icmp", "tls", "websocket"]);
const agentCapabilities = z
  .array(agentCapability)
  .min(1)
  .max(7)
  .refine((v) => new Set(v).size === v.length, "Duplicate capabilities");
export type AgentView = {
  id: string;
  name: string;
  capabilities: string[];
  version: string | null;
  createdAt: number;
  enrolledAt: number | null;
  lastSeen: number | null;
  revokedAt: number | null;
  enrollmentExpiresAt: number | null;
  status: "pending" | "expired" | "online" | "offline" | "revoked";
};
export const agentCreateInput = z.object({ name: z.string().trim().min(1).max(80) }).strict();
export const agentEnrollmentInput = z
  .object({
    token: z.string().regex(/^ae1_[a-f0-9]{64}$/),
    protocolVersion: z.literal(1),
    version: z.string().trim().min(1).max(80),
    capabilities: agentCapabilities,
  })
  .strict();
export const agentHeartbeatInput = agentEnrollmentInput.omit({ token: true });
export const agentCredential = z.string().regex(/^ac1_[a-f0-9]{64}$/);

export const agentAssignmentInput = z.object({ agentId: z.string().uuid().nullable() }).strict();

// Leased probe jobs: server validates ownership, freshness and monitor version separately.
export const agentJobSchema = z
  .object({
    protocolVersion: z.literal(1),
    jobId: z.string().uuid(),
    agentId: z.string().uuid(),
    lease: z.string().uuid(),
    monitorVersion: z.number().int().positive(),
    job: jobSchema,
  })
  .strict();
export const agentResultInput = z
  .object({
    protocolVersion: z.literal(1),
    jobId: z.string().uuid(),
    lease: z.string().uuid(),
    result: probeResultSchema,
  })
  .strict();
export const channelInput = z
  .object({
    name: z.string().trim().min(1).max(80),
    type: z.enum(["webhook", "slack", "discord", "telegram", "ntfy"]),
    url: z.string().url().max(2048).optional(),
    token: z.string().max(512).optional(),
    chatId: z.string().max(80).optional(),
    topic: z.string().max(80).optional(),
    secret: z.string().max(512).optional(),
  })
  .superRefine((v, c) => {
    if (v.type === "telegram") {
      if (!v.token)
        c.addIssue({ code: "custom", path: ["token"], message: "Enter a Telegram bot token" });
      if (!v.chatId)
        c.addIssue({ code: "custom", path: ["chatId"], message: "Enter a Telegram chat ID" });
    } else if (!v.url)
      c.addIssue({ code: "custom", path: ["url"], message: "Enter a provider endpoint URL" });
    if (v.url && !hasHttpProtocol(v.url))
      c.addIssue({ code: "custom", path: ["url"], message: "Only HTTP(S) is supported" });
  });
export type ChannelInput = z.infer<typeof channelInput>;
export const pageInput = z.object({
  slug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .min(1)
    .max(60),
  title: z.string().trim().min(1).max(120),
  description: z.string().max(1000).default(""),
  published: z.boolean().default(false),
  monitorIds: z.array(z.string().uuid()).max(100),
});
export { maintenanceInput, maintenanceRecurrence } from "./maintenance";
export type { MaintenanceInput, MaintenanceRecurrence, MaintenanceView } from "./maintenance";
export type MonitorView = {
  id: string;
  name: string;
  type: "http" | "http-json" | "push" | "tcp" | "dns" | "tls" | "websocket" | "icmp";
  status: Status;
  paused: boolean;
  latency: number | null;
  lastChecked: number | null;
  message: string;
  groupName: string | null;
  tags: string[];
  interval: number;
  agentId?: string | null;
};
