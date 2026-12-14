import type { z } from "zod";

export type ValidationIssue = { path: (string | number)[]; message: string };
export const validationMessage = "Please correct the highlighted fields.";
const fields = new Set([
  "name",
  "type",
  "jsonAssertions",
  "wsMode",
  "wsSend",
  "wsExpected",
  "wsMatch",
  "tlsWarnDays",
  "tlsFailDays",
  "dnsName",
  "dnsRecord",
  "resolver",
  "expectedAnswers",
  "dnsMatch",
  "host",
  "port",
  "url",
  "method",
  "headers",
  "body",
  "keyword",
  "invert",
  "statusMin",
  "statusMax",
  "interval",
  "failureThreshold",
  "recoveryThreshold",
  "retryInterval",
  "timeout",
  "grace",
  "tags",
  "channelIds",
  "agentId",
  "token",
  "protocolVersion",
  "version",
  "capabilities",
  "credential",
  "jobId",
  "lease",
  "result",
  "slug",
  "title",
  "description",
  "published",
  "monitorIds",
  "startsAt",
  "endsAt",
  "recurrence",
  "enabled",
  "topic",
  "secret",
  "chatId",
  "message",
  "hours",
]);
// Only static, reviewed schema messages may leave the API. Zod's default record/enum
// diagnostics can contain submitted property names, and custom messages may contain values.
const custom = new Set([
  "Retry interval cannot exceed the check interval",
  "Enter a hostname or IP address without a URL, port or credentials",
  "Enter an ASCII DNS name (or punycode), not an IP, URL, port or credentials",
  "Use a JSON Pointer such as /status or /items/0/healthy (empty selects the root)",
  "Add at least one JSON assertion",
  "Use notEquals/notExists instead of HTTP inversion for JSON monitors",
  "JSON assertions require the HTTP JSON monitor type",
  "DNS monitors need a question name",
  "DNS does not support HTTP inversion",
  "Invalid expected answer for the selected DNS record type",
  "Warning threshold must be at least the failure threshold",
  "TCP/TLS monitors need a host and port",
  "TCP/TLS does not support HTTP inversion",
  "HTTP monitors need a URL",
  "Choose each parent only once",
  "Choose each monitor only once",
  "ICMP monitors need a hostname or IP address",
  "ICMP checks do not use a port",
  "ICMP monitors use Host, not a URL",
  "ICMP checks do not support HTTP settings or inversion",
  "Only HTTP(S) is supported",
  "Enter a ws:// or wss:// URL without credentials or a fragment",
  "Sending or asserting text requires WebSocket message mode",
  "Contains matching requires non-empty expected text",
  "WebSocket checks do not support HTTP status assertions",
  "WebSocket checks do not support HTTP headers, bodies, keywords, methods or inversion",
  "WebSocket settings require the WebSocket monitor type",
  "WebSocket text must be at most 4096 UTF-8 bytes",
  "Enter valid Unicode text without unpaired surrogates",
  "Minimum status must not exceed maximum status",
  "Enter a provider endpoint URL",
  "Enter a Telegram bot token",
  "Enter a Telegram chat ID",
  "End time must be after start time and no more than 31 days later",
  "Enter a valid calendar date",
  "Enter a valid date and time.",
  "Enter a valid IANA timezone, such as Europe/Berlin or UTC",
  "Select each weekday only once",
  "Last start date must be on or after first start date",
  "Recurring schedules use local time, not UTC start/end timestamps",
]);
function safePath(path: PropertyKey[]): (string | number)[] {
  const root = path[0];
  if (typeof root !== "string" || !fields.has(root)) return [];
  if (root === "recurrence") {
    const field = path[1];
    return [
      root,
      ...(["timeZone", "weekdays", "startTime", "durationMinutes", "startDate", "endDate"].includes(
        String(field),
      )
        ? [String(field)]
        : []),
    ];
  }
  if (root === "jsonAssertions") {
    const index = path[1],
      key = path[2];
    if (Number.isInteger(index) && typeof index === "number" && index >= 0 && index < 10)
      return [
        root,
        index,
        ...(["pointer", "operator", "value"].includes(String(key)) ? [String(key)] : []),
      ];
  }
  if (
    ["expectedAnswers", "tags", "channelIds", "monitorIds", "capabilities"].includes(root) &&
    typeof path[1] === "number" &&
    Number.isInteger(path[1]) &&
    path[1] >= 0 &&
    path[1] < 100
  )
    return [root, path[1]];
  // Collapse arbitrary record keys and all other nested paths to the known field.
  return [root];
}
export function validationIssues(error: z.ZodError): ValidationIssue[] {
  const result: ValidationIssue[] = [];
  for (const issue of error.issues) {
    // A WebSocket URL has its own reviewed protocol diagnostic, not the HTTP-only hint.
    if (
      issue.code === "invalid_format" &&
      issue.path[0] === "url" &&
      error.issues.some(
        (other) =>
          other.code === "custom" &&
          other.message === "Enter a ws:// or wss:// URL without credentials or a fragment",
      )
    )
      continue;
    const path = safePath(issue.path),
      root = path[0];
    let message = "Enter a valid value for this field.";
    if (issue.code === "custom" && custom.has(issue.message)) message = issue.message;
    else if (issue.code === "too_small" || issue.code === "too_big") {
      const bound = issue.code === "too_small" ? issue.minimum : issue.maximum;
      if (typeof bound === "number" && Number.isFinite(bound)) {
        if (issue.origin === "string")
          message =
            issue.code === "too_small"
              ? `Enter at least ${bound} character${bound === 1 ? "" : "s"}.`
              : `Use ${bound} characters or fewer.`;
        else if (issue.origin === "array")
          message =
            issue.code === "too_small"
              ? `Select at least ${bound} item${bound === 1 ? "" : "s"}.`
              : `Use ${bound} items or fewer.`;
        else if (issue.origin === "number")
          message =
            issue.code === "too_small" ? `Enter ${bound} or more.` : `Enter ${bound} or less.`;
      }
    } else if (issue.code === "invalid_type") {
      message = ["startsAt", "endsAt"].includes(String(root))
        ? "Enter a valid date and time."
        : issue.expected === "number"
          ? "Enter a valid number."
          : issue.expected === "int"
            ? "Enter a whole number."
            : issue.expected === "string"
              ? "Enter text for this field."
              : "Enter a value of the required type.";
    } else if (issue.code === "invalid_format") {
      message =
        root === "url"
          ? "Enter a complete URL beginning with http:// or https://."
          : root === "slug"
            ? "Use lowercase letters, numbers and single hyphens, e.g. my-services."
            : root === "resolver"
              ? "Enter a resolver IP address without a URL or port."
              : "Use the required format for this field.";
    } else if (issue.code === "invalid_union") {
      message =
        root === "resolver"
          ? "Enter a resolver IP address without a URL or port."
          : root === "jsonAssertions"
            ? path[2] === "operator"
              ? "Choose one of the available JSON assertion operators."
              : "Enter a quoted string, number, boolean or null as the expected JSON value."
            : "Enter a value of the required type.";
    } else if (issue.code === "invalid_key" && root === "headers")
      message = "Use header names of 100 characters or fewer.";
    else if (issue.code === "invalid_value") message = "Choose one of the available options.";
    else if (issue.code === "unrecognized_keys") message = "Remove unsupported fields.";
    const detail = { path, message };
    if (!result.some((entry) => JSON.stringify(entry) === JSON.stringify(detail)))
      result.push(detail);
    if (result.length === 20) break;
  }
  return result;
}
