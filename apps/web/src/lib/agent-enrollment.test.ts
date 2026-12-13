import { describe, expect, it } from "vitest";
import { enrollmentCommands, enrollmentGrant } from "./agent-enrollment";
const id = "11111111-1111-4111-8111-111111111111";
const token = "ae1_" + "a".repeat(64);
describe("private enrollment instructions", () => {
  it("accepts only bounded enrollment responses and copies only known fields", () => {
    expect(
      enrollmentGrant({ id, enrollmentToken: token, expiresAt: 1000, credential: "do-not-copy" }),
    ).toEqual({ id, enrollmentToken: token, expiresAt: 1000 });
  });
  it.each([
    null,
    {},
    { id: "invalid", enrollmentToken: token, expiresAt: 1000 },
    { id, enrollmentToken: "ac1_" + "a".repeat(64), expiresAt: 1000 },
    { id, enrollmentToken: token, expiresAt: Infinity },
    { id, enrollmentToken: token, expiresAt: -1 },
    { id, enrollmentToken: token, expiresAt: 9e15 },
  ])("rejects malformed grants without echoing data (%#)", (input) => {
    expect(() => enrollmentGrant(input)).toThrow(
      "Enrollment response was unreadable. The operation may have succeeded; refresh inventory and renew that record if needed.",
    );
  });
  it("prompts for the token instead of embedding it in history or argv", () => {
    const script = enrollmentCommands("https://app.example:8443", id)!;
    expect(script).toContain("export AGENT_SERVER_URL='https://app.example:8443'");
    expect(script).toContain(`export AGENT_STATE_DIR="$PWD/data/agent-${id}"`);
    expect(script).toContain("read -rsp 'Enrollment token: ' AGENT_ENROLLMENT_TOKEN");
    expect(script).toContain("pnpm agent enroll\nunset AGENT_ENROLLMENT_TOKEN\npnpm agent run");
    expect(script).not.toContain("ae1_");
    expect(script).not.toContain("ac1_");
    expect(script).not.toContain("AGENT_ALLOW_HTTP_LOOPBACK");
    expect(script).not.toContain("rm ");
  });
  it.each(["http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000"])(
    "requires an explicit development opt-in for %s",
    (origin) => {
      expect(enrollmentCommands(origin, id)).toContain("export AGENT_ALLOW_HTTP_LOOPBACK=true");
    },
  );
  it.each([
    "http://app.example",
    "http://192.168.1.1",
    "http://localhost.attacker.example",
    "https://user:secret@app.example",
    "https://app.example/path",
    "https://app.example?secret",
    "https://app.example#secret",
    "file:///tmp/agent",
    "not-an-origin",
  ])("refuses unsafe or non-origin setup addresses (%s)", (origin) => {
    expect(enrollmentCommands(origin, id)).toBeNull();
  });
  it("shell-quotes origins and rejects injected state-directory identifiers", () => {
    expect(enrollmentCommands("https://app'example.com", id)).toContain(
      "'https://app'\\''example.com'",
    );
    expect(enrollmentCommands("https://app.example", "$(touch /tmp/never)")).toBeNull();
  });
});
