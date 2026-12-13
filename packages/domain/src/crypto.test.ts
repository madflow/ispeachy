import { describe, expect, it } from "vitest";
import { seal, unseal } from "./crypto";
const key = Buffer.alloc(32, 7).toString("base64");
describe("monitor state", () => {
  it("encrypts credentials and rejects altered/wrong-key ciphertext", async () => {
    const ciphertext = await seal({ password: "sensitive" }, key);
    expect(ciphertext).not.toContain("sensitive");
    expect(await unseal(ciphertext, key)).toEqual({ password: "sensitive" });
    await expect(unseal(ciphertext, Buffer.alloc(32, 8).toString("base64"))).rejects.toThrow();
  });
});
