type Runner = (args: string[], env: NodeJS.ProcessEnv, quiet?: boolean) => Promise<string>;

// Use Wrangler's public CLI, not its private credential files. OAuth tokens stay
// in memory for read-only discovery. Deployment CLIs use their own login or the supplied API token.
export async function cloudflareAuthentication(env: NodeJS.ProcessEnv, run: Runner) {
  const args = ["--filter", "@ispeachy/web", "exec", "wrangler"];
  let accountId = env.CLOUDFLARE_ACCOUNT_ID;
  if (!accountId) {
    let identity: { loggedIn?: boolean; accounts?: { id: string; name: string }[] };
    try {
      identity = JSON.parse(await run([...args, "whoami", "--json"], env, true));
    } catch {
      throw new Error(
        "Unable to identify the Cloudflare account. Run pnpm --filter @ispeachy/web exec wrangler login, or set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID for CI",
      );
    }
    if (!identity.loggedIn)
      throw new Error(
        "Not logged in to Wrangler; run pnpm --filter @ispeachy/web exec wrangler login",
      );
    if (identity.accounts?.length !== 1)
      throw new Error(
        "Set CLOUDFLARE_ACCOUNT_ID to select an account; automatic selection requires exactly one accessible account",
      );
    accountId = identity.accounts[0].id;
  }
  if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new Error("Invalid Cloudflare account ID");
  let token = env.CLOUDFLARE_API_TOKEN;
  // Custom origins need no direct API discovery; Wrangler handles authentication.
  if (!token && !env.BETTER_AUTH_URL) {
    try {
      const credentials = JSON.parse(
        await run([...args, "auth", "token", "--json"], env, true),
      ) as { type: string; token?: string };
      if (!["oauth", "api_token"].includes(credentials.type) || !credentials.token)
        throw new Error("Unsupported credentials");
      token = credentials.token;
    } catch {
      // Never propagate parse errors or raw credential output into diagnostics.
      throw new Error(
        "Unable to obtain Wrangler authentication for origin discovery. Run Wrangler login, or set an API token for CI",
      );
    }
  }
  return { accountId, token };
}
