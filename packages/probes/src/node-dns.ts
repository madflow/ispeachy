import { lookup } from "node:dns/promises";
import type { LookupAddress } from "node:dns";
import { isPublicAddress, ExecutionError } from "./index";

// OS getaddrinfo cannot be cancelled. Bound outstanding work even after callers abort.
let pendingLookups = 0;
export async function publicAddresses(
  host: string,
  signal?: AbortSignal,
): Promise<LookupAddress[]> {
  signal?.throwIfAborted();
  if (pendingLookups >= 16) throw new ExecutionError("DNS resolver busy");
  pendingLookups++;
  const addresses = await new Promise<LookupAddress[]>((resolve, reject) => {
    const abort = () => reject(new DOMException("Request aborted", "AbortError"));
    signal?.addEventListener("abort", abort, { once: true });
    lookup(host, { all: true })
      .then(resolve, reject)
      .finally(() => {
        pendingLookups--;
        signal?.removeEventListener("abort", abort);
      });
  });
  signal?.throwIfAborted();
  if (!addresses.length || addresses.some((a) => !isPublicAddress(a.address)))
    throw new ExecutionError("DNS resolved to a reserved destination");
  return addresses;
}
