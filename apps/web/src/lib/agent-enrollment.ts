export type EnrollmentGrant = { id: string; enrollmentToken: string; expiresAt: number };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function enrollmentGrant(value: unknown): EnrollmentGrant {
  if (
    value &&
    typeof value === "object" &&
    "id" in value &&
    "enrollmentToken" in value &&
    "expiresAt" in value &&
    typeof value.id === "string" &&
    uuid.test(value.id) &&
    typeof value.enrollmentToken === "string" &&
    /^ae1_[a-f0-9]{64}$/.test(value.enrollmentToken) &&
    typeof value.expiresAt === "number" &&
    Number.isSafeInteger(value.expiresAt) &&
    value.expiresAt > 0 &&
    value.expiresAt <= 8640000000000000
  )
    return { id: value.id, enrollmentToken: value.enrollmentToken, expiresAt: value.expiresAt };
  throw new Error(
    "Enrollment response was unreadable. The operation may have succeeded; refresh inventory and renew that record if needed.",
  );
}
function quote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
// The token is deliberately NOT an argument: the command prompts without history/argv disclosure.
export function enrollmentCommands(origin: string, id: string): string | null {
  try {
    const url = new URL(origin);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      !uuid.test(id) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    )
      return null;
    return [
      `export AGENT_SERVER_URL=${quote(url.origin)}`,
      `export AGENT_STATE_DIR="$PWD/data/agent-${id}"`,
      ...(url.protocol === "http:"
        ? [
            "# Local development only; never enable plaintext remote enrollment.",
            "export AGENT_ALLOW_HTTP_LOOPBACK=true",
          ]
        : []),
      "unset AGENT_ENROLLMENT_TOKEN AGENT_ENROLLMENT_TOKEN_FILE",
      "read -rsp 'Enrollment token: ' AGENT_ENROLLMENT_TOKEN; echo",
      "export AGENT_ENROLLMENT_TOKEN",
      "pnpm agent enroll",
      "unset AGENT_ENROLLMENT_TOKEN",
      "pnpm agent run",
    ].join("\n");
  } catch {
    return null;
  }
}
