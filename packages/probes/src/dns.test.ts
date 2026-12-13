import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { monitorInput } from "@ispeachy/contracts";
import { executeNodeJob } from "./node";
import { executeHttp } from "./index";

const mocks = vi.hoisted(() => ({
  constructed: vi.fn(),
  servers: vi.fn(),
  cancel: vi.fn(),
  A: vi.fn(),
  AAAA: vi.fn(),
  CNAME: vi.fn(),
  MX: vi.fn(),
  TXT: vi.fn(),
  NS: vi.fn(),
}));
vi.mock("node:dns/promises", () => ({
  Resolver: class {
    constructor(options: unknown) {
      mocks.constructed(options);
    }
    setServers = mocks.servers;
    cancel = mocks.cancel;
    resolve4 = mocks.A;
    resolve6 = mocks.AAAA;
    resolveCname = mocks.CNAME;
    resolveMx = mocks.MX;
    resolveTxt = mocks.TXT;
    resolveNs = mocks.NS;
  },
  lookup: vi.fn(),
}));
function job(overrides: Record<string, unknown> = {}) {
  return {
    id: crypto.randomUUID(),
    slot: Date.now(),
    expiresAt: Date.now() + 45000,
    config: monitorInput.parse({
      name: "DNS",
      type: "dns",
      dnsName: "Monitor.Example.",
      timeout: 1,
      ...overrides,
    }),
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.A.mockResolvedValue(["192.0.2.10"]);
  mocks.AAAA.mockResolvedValue(["2001:db8::10"]);
  mocks.CNAME.mockResolvedValue(["Alias.Example."]);
  mocks.MX.mockResolvedValue([{ priority: 10, exchange: "Mail.Example." }]);
  mocks.TXT.mockResolvedValue([["part", " two"], ["other"]]);
  mocks.NS.mockResolvedValue(["ns.example."]);
});
afterEach(() => vi.useRealTimers());
it("uses only the selected literal public resolver and absolute question name", async () => {
  expect(await executeNodeJob(job({ expectedAnswers: ["192.0.2.10"] }))).toMatchObject({
    ok: true,
    message: "DNS assertion passed",
  });
  expect(mocks.servers).toHaveBeenCalledWith(["1.1.1.1"]);
  expect(mocks.A).toHaveBeenCalledWith("monitor.example.");
  expect(mocks.constructed).toHaveBeenCalledWith({ timeout: 1000, tries: 1 });
  expect(mocks.cancel).toHaveBeenCalled();
});
it.each([
  { dnsRecord: "AAAA", expectedAnswers: ["2001:0DB8:0000:0000:0000:0000:0000:0010"] },
  { dnsRecord: "CNAME", expectedAnswers: ["alias.example"] },
  { dnsRecord: "MX", expectedAnswers: ["010 MAIL.EXAMPLE"] },
  { dnsRecord: "NS", expectedAnswers: ["NS.EXAMPLE"] },
  { dnsRecord: "TXT", expectedAnswers: ["part two"] },
])("normalizes assertions for $dnsRecord", async (overrides) => {
  expect((await executeNodeJob(job(overrides))).ok).toBe(true);
});
it("compares order-independent sets, including private answer data without connecting to it", async () => {
  mocks.A.mockResolvedValue(["10.0.0.5", "192.0.2.10", "10.0.0.5"]);
  expect((await executeNodeJob(job({ expectedAnswers: ["10.0.0.5"] }))).ok).toBe(true);
  expect((await executeNodeJob(job({ expectedAnswers: ["10.0.0.5"], dnsMatch: "exact" }))).ok).toBe(
    false,
  );
  expect(
    (await executeNodeJob(job({ expectedAnswers: ["192.0.2.10", "10.0.0.5"], dnsMatch: "exact" })))
      .ok,
  ).toBe(true);
});
it("supports null MX and empty TXT records without confusing absence with an empty value", async () => {
  mocks.MX.mockResolvedValueOnce([{ priority: 0, exchange: "" }]);
  expect(
    (await executeNodeJob(job({ dnsRecord: "MX", expectedAnswers: ["0 ."], dnsMatch: "exact" })))
      .ok,
  ).toBe(true);
  mocks.TXT.mockResolvedValueOnce([[""]]);
  expect(
    (await executeNodeJob(job({ dnsRecord: "TXT", expectedAnswers: [""], dnsMatch: "exact" }))).ok,
  ).toBe(true);
});
it("keeps TXT case, whitespace and record boundaries significant", async () => {
  expect((await executeNodeJob(job({ dnsRecord: "TXT", expectedAnswers: ["PART TWO"] }))).ok).toBe(
    false,
  );
  expect((await executeNodeJob(job({ dnsRecord: "TXT", expectedAnswers: ["part two "] }))).ok).toBe(
    false,
  );
  expect(
    (await executeNodeJob(job({ dnsRecord: "TXT", expectedAnswers: ["part twoother"] }))).ok,
  ).toBe(false);
});
it.each(["ENOTFOUND", "ENODATA"])("reports %s as a missing record observation", async (code) => {
  mocks.A.mockRejectedValueOnce(Object.assign(new Error("secret DNS body"), { code }));
  expect(await executeNodeJob(job())).toMatchObject({ ok: false, message: "DNS record not found" });
});
it("requires at least one record without expectations and bounds record count/bytes", async () => {
  mocks.A.mockResolvedValueOnce([]);
  expect((await executeNodeJob(job())).ok).toBe(false);
  mocks.A.mockResolvedValueOnce(Array(65).fill("192.0.2.10"));
  await expect(executeNodeJob(job())).rejects.toThrow("size limit");
  mocks.TXT.mockResolvedValueOnce([["x".repeat(16385)]]);
  await expect(executeNodeJob(job({ dnsRecord: "TXT" }))).rejects.toThrow("size limit");
});
it.each(["127.0.0.1", "169.254.169.254", "10.0.0.1", "::1", "::ffff:127.0.0.1"])(
  "rejects non-public resolver %s before creating a resolver",
  async (resolver) => {
    await expect(executeNodeJob(job({ resolver }))).rejects.toThrow("public IP");
    expect(mocks.constructed).not.toHaveBeenCalled();
  },
);
it("rejects private question namespaces and uses bracketed IPv6 resolver literals", async () => {
  await expect(executeNodeJob(job({ dnsName: "service.internal" }))).rejects.toThrow(
    "not permitted",
  );
  expect((await executeNodeJob(job({ resolver: "2606:4700:4700::1111" }))).ok).toBe(true);
  expect(mocks.servers).toHaveBeenCalledWith(["[2606:4700:4700::1111]"]);
});
it("keeps resolver errors and timeout infrastructure-only, cancelling pending queries", async () => {
  mocks.A.mockRejectedValueOnce(Object.assign(new Error("secret error"), { code: "ESERVFAIL" }));
  await expect(executeNodeJob(job())).rejects.toThrow("DNS resolver unavailable");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  mocks.A.mockImplementationOnce(() => new Promise(() => {}));
  const pending = expect(executeNodeJob(job())).rejects.toThrow("timed out");
  await vi.advanceTimersByTimeAsync(1001);
  await pending;
  expect(mocks.cancel).toHaveBeenCalled();
});
it("cancels on caller abort and refuses native HTTP execution", async () => {
  mocks.A.mockImplementationOnce(() => new Promise(() => {}));
  const controller = new AbortController(),
    pending = executeNodeJob(job(), controller.signal);
  controller.abort();
  await expect(pending).rejects.toThrow("cancelled");
  await expect(executeHttp(job().config)).rejects.toThrow("HTTP executor");
});
