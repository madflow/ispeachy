import { sqliteTable, text, integer, real, index, primaryKey } from "drizzle-orm/sqlite-core";
import type { MaintenanceRecurrence } from "@ispeachy/contracts";
export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  twoFactorEnabled: integer("two_factor_enabled", { mode: "boolean" }).notNull().default(false),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});
export const twoFactor = sqliteTable("two_factor", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => user.id, { onDelete: "cascade" }),
  secret: text("secret").notNull(),
  backupCodes: text("backup_codes").notNull(),
  verified: integer("verified", { mode: "boolean" }).notNull().default(false),
  failedVerificationCount: integer("failed_verification_count").notNull().default(0),
  lockedUntil: integer("locked_until", { mode: "timestamp_ms" }),
});
export const apikey = sqliteTable(
  "apikey",
  {
    id: text("id").primaryKey(),
    configId: text("config_id").notNull().default("default"),
    referenceId: text("reference_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    key: text("key").notNull().unique(),
    name: text("name"),
    start: text("start"),
    prefix: text("prefix"),
    permissions: text("permissions"),
    metadata: text("metadata"),
    enabled: integer("enabled", { mode: "boolean" }).default(true),
    rateLimitEnabled: integer("rate_limit_enabled", { mode: "boolean" }).default(true),
    rateLimitTimeWindow: integer("rate_limit_time_window"),
    rateLimitMax: integer("rate_limit_max"),
    requestCount: integer("request_count").default(0),
    remaining: integer("remaining"),
    refillInterval: integer("refill_interval"),
    refillAmount: integer("refill_amount"),
    lastRefillAt: integer("last_refill_at", { mode: "timestamp_ms" }),
    lastRequest: integer("last_request", { mode: "timestamp_ms" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("apikey_owner_idx").on(t.referenceId)],
);
export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("session_user_idx").on(t.userId)],
);
export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("account_user_idx").on(t.userId)],
);
export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);
export const rateLimit = sqliteTable("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  lastRequest: integer("last_request", { mode: "number" }).notNull(),
});
export const monitors = sqliteTable("monitors", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  type: text("type").notNull(),
  agentId: text("agent_id").references(() => agents.id),
  config: text("config").notNull(),
  groupName: text("group_name"),
  tags: text("tags", { mode: "json" }).$type<string[]>().notNull(),
  paused: integer("paused", { mode: "boolean" }).notNull().default(false),
  interval: integer("interval").notNull().default(60),
  status: text("status").notNull().default("pending"),
  failures: integer("failures").notNull().default(0),
  recoverySuccesses: integer("recovery_successes").notNull().default(0),
  latency: real("latency"),
  message: text("message").notNull().default("Awaiting first check"),
  lastChecked: integer("last_checked"),
  nextCheck: integer("next_check").notNull().default(0),
  lease: text("lease"),
  leaseUntil: integer("lease_until").notNull().default(0),
  version: integer("version").notNull().default(1),
  pushHash: text("push_hash").unique(),
  lastPush: integer("last_push"),
  pushStatus: integer("push_status", { mode: "boolean" }).notNull().default(true),
  pushLatency: real("push_latency"),
  pushMessage: text("push_message").notNull().default("Heartbeat received"),
  createdAt: integer("created_at").notNull(),
});
export const monitorDependencies = sqliteTable(
  "monitor_dependencies",
  {
    monitorId: text("monitor_id")
      .notNull()
      .references(() => monitors.id, { onDelete: "cascade" }),
    parentId: text("parent_id")
      .notNull()
      .references(() => monitors.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.monitorId, t.parentId] }),
    index("monitor_dependencies_parent_idx").on(t.parentId),
  ],
);
export const agents = sqliteTable("agents", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  enrollmentHash: text("enrollment_hash").unique(),
  enrollmentExpiresAt: integer("enrollment_expires_at"),
  credentialHash: text("credential_hash").unique(),
  capabilities: text("capabilities", { mode: "json" }).$type<string[]>().notNull(),
  version: text("version"),
  createdAt: integer("created_at").notNull(),
  enrolledAt: integer("enrolled_at"),
  lastSeen: integer("last_seen"),
  lastPoll: integer("last_poll"),
  revokedAt: integer("revoked_at"),
});
export const agentJobs = sqliteTable(
  "agent_jobs",
  {
    id: text("id").primaryKey(),
    agentId: text("agent_id")
      .notNull()
      .references(() => agents.id),
    credentialHash: text("credential_hash").notNull(),
    monitorId: text("monitor_id")
      .notNull()
      .references(() => monitors.id, { onDelete: "cascade" }),
    monitorVersion: integer("monitor_version").notNull(),
    slot: integer("slot").notNull(),
    lease: text("lease").notNull(),
    expiresAt: integer("expires_at").notNull(),
    deliveredAt: integer("delivered_at"),
    manual: integer("manual", { mode: "boolean" }).notNull().default(false),
    manualResult: text("manual_result", { mode: "json" }).$type<{
      ok: boolean;
      message: string;
      latency: number | null;
      observedAt: number;
    }>(),
    completionToken: text("completion_token"),
  },
  (t) => [index("agent_jobs_agent_idx").on(t.agentId)],
);
export const checkBuckets = sqliteTable(
  "check_buckets",
  {
    monitorId: text("monitor_id")
      .notNull()
      .references(() => monitors.id, { onDelete: "cascade" }),
    hour: integer("hour").notNull(),
    samples: text("samples", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.monitorId, t.hour] })],
);
export const hourly = sqliteTable(
  "hourly",
  {
    monitorId: text("monitor_id")
      .notNull()
      .references(() => monitors.id, { onDelete: "cascade" }),
    hour: integer("hour").notNull(),
    up: integer("up").notNull(),
    down: integer("down").notNull(),
    unknown: integer("unknown").notNull(),
    latency: real("latency"),
  },
  (t) => [primaryKey({ columns: [t.monitorId, t.hour] })],
);
export const daily = sqliteTable(
  "daily",
  {
    monitorId: text("monitor_id")
      .notNull()
      .references(() => monitors.id, { onDelete: "cascade" }),
    day: integer("day").notNull(),
    up: integer("up").notNull(),
    down: integer("down").notNull(),
  },
  (t) => [primaryKey({ columns: [t.monitorId, t.day] })],
);
export const incidents = sqliteTable(
  "incidents",
  {
    id: text("id").primaryKey(),
    monitorId: text("monitor_id")
      .notNull()
      .references(() => monitors.id, { onDelete: "cascade" }),
    startedAt: integer("started_at").notNull(),
    resolvedAt: integer("resolved_at"),
    message: text("message").notNull(),
  },
  (t) => [index("incident_monitor_idx").on(t.monitorId)],
);
export const channels = sqliteTable("channels", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  type: text("type").notNull(),
  config: text("config").notNull(),
});
export const outbox = sqliteTable("outbox", {
  id: text("id").primaryKey(),
  monitorId: text("monitor_id").references(() => monitors.id, { onDelete: "cascade" }),
  channelId: text("channel_id")
    .notNull()
    .references(() => channels.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  payload: text("payload").notNull(),
  attempts: integer("attempts").notNull().default(0),
  nextAttempt: integer("next_attempt").notNull(),
  status: text("status").notNull().default("pending"),
  leaseUntil: integer("lease_until").notNull().default(0),
  lastError: text("last_error"),
  createdAt: integer("created_at").notNull(),
});
export const statusPages = sqliteTable("status_pages", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  published: integer("published", { mode: "boolean" }).notNull().default(false),
  monitorIds: text("monitor_ids", { mode: "json" }).$type<string[]>().notNull(),
  incident: text("incident"),
  incidentAt: integer("incident_at"),
});
export const maintenance = sqliteTable("maintenance", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  startsAt: integer("starts_at"),
  endsAt: integer("ends_at"),
  monitorIds: text("monitor_ids", { mode: "json" }).$type<string[]>().notNull(),
  recurrence: text("recurrence", { mode: "json" }).$type<MaintenanceRecurrence>(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
});
