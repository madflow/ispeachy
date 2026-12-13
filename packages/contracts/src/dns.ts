import { z } from "zod";
const ipv4 = z.ipv4(),
  ipv6 = z.ipv6();

export const dnsNameInput = z
  .string()
  .trim()
  .min(1)
  .max(254)
  .refine((value) => {
    const name = value.replace(/\.$/, "");
    return (
      name.length <= 253 &&
      !ipv4.safeParse(name).success &&
      name
        .split(".")
        .every((label) => /^[a-zA-Z0-9_](?:[a-zA-Z0-9_-]{0,61}[a-zA-Z0-9_])?$/.test(label))
    );
  }, "Enter an ASCII DNS name (or punycode), not an IP, URL, port or credentials");
export const dnsRecordInput = z.enum(["A", "AAAA", "CNAME", "MX", "TXT", "NS"]);
export const dnsResolverInput = z.union([ipv4, ipv6, z.literal("cloudflare-doh")]);
export function validDnsExpected(record: string, value: string) {
  if (record === "TXT") return true;
  if (record === "A") return ipv4.safeParse(value.trim()).success;
  if (record === "AAAA") return ipv6.safeParse(value.trim()).success;
  if (record === "MX") {
    const match = /^(\d{1,5})\s+(.+)$/.exec(value.trim());
    return Boolean(
      match &&
      Number(match[1]) <= 65535 &&
      ((Number(match[1]) === 0 && match[2] === ".") || dnsNameInput.safeParse(match[2]).success),
    );
  }
  return dnsNameInput.safeParse(value.trim()).success;
}
