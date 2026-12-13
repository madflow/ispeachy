import { expect, it } from "vitest";
import { monitorInput, monitorMutationInput } from "./index";

it("requires an explicit TCP host and integer port and separates assignment from configuration", () => {
  const input = { name: "TCP", type: "tcp", host: "service.example", port: 443 };
  expect(monitorInput.parse(input)).toMatchObject(input);
  expect(monitorInput.safeParse({ ...input, host: undefined }).success).toBe(false);
  for (const port of [undefined, 0, 65536, 1.5, "443"])
    expect(monitorInput.safeParse({ ...input, port }).success).toBe(false);
  const agentId = crypto.randomUUID();
  const mutation = monitorMutationInput.parse({ ...input, agentId });
  expect(mutation.agentId).toBe(agentId);
  expect(monitorInput.parse(mutation)).not.toHaveProperty("agentId");
  expect(monitorInput.parse({ ...input, host: "2606:4700:4700::1111" }).host).toBe(
    "2606:4700:4700::1111",
  );
});
it.each([
  "https://example.com",
  "user:pass@example.com",
  "example.com:443",
  "[2606:4700:4700::1111]:80",
  "[2606:4700:4700::1111]:443",
  "example.com/path",
  "example.com?x=1",
  "example.com#x",
  "example%2ecom",
  "foo bar",
  "[fe80::1%eth0]",
])("rejects URL/credential/port ambiguity in TCP host: %s", (host) => {
  expect(monitorInput.safeParse({ name: "TCP", type: "tcp", host, port: 443 }).success).toBe(false);
});
