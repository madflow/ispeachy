// Discover the final auth origin before publishing; no provisional deployment/cache.
export async function cloudflareOrigin(
  env: NodeJS.ProcessEnv,
  name: string,
  fetcher: typeof fetch = fetch,
): Promise<string> {
  if (env.BETTER_AUTH_URL) return new URL(env.BETTER_AUTH_URL).origin;
  const response = await fetcher(
    "https://api.cloudflare.com/client/v4/accounts/" +
      env.CLOUDFLARE_ACCOUNT_ID +
      "/workers/subdomain",
    {
      headers: { authorization: "Bearer " + env.CLOUDFLARE_API_TOKEN },
      signal: AbortSignal.timeout(30000),
    },
  );
  if (!response.ok)
    throw new Error("Cloudflare subdomain discovery failed; verify account and token permissions");
  const body = (await response.json()) as { success: boolean; result?: { subdomain?: string } };
  if (!body.success || !body.result?.subdomain)
    throw new Error(
      "Enable a workers.dev subdomain, or set BETTER_AUTH_URL to an already routed HTTPS origin",
    );
  return "https://" + name + "." + body.result.subdomain + ".workers.dev";
}
