type Runner = (args: string[], env: NodeJS.ProcessEnv, quiet?: boolean) => Promise<string>;

export async function cloudflareAuthentication(env: NodeJS.ProcessEnv, run: Runner) {
  const web = ["--filter", "@ispeachy/web", "exec"];
  let token = env.CLOUDFLARE_API_TOKEN;
  if (!token) {
    try {
      const credentials = JSON.parse(
        await run([...web, "wrangler", "auth", "token", "--json"], env, true),
      );
      if (
        !["oauth", "api_token"].includes(credentials.type) ||
        typeof credentials.token !== "string" ||
        !credentials.token.trim()
      )
        throw new Error("Unsupported credentials");
      token = credentials.token;
    } catch {
      // Parsing errors may include credentials. Never forward the command output.
      throw new Error(
        "Unable to obtain Wrangler authentication. Run make cf-login or set CLOUDFLARE_API_TOKEN",
      );
    }
  }

  let accountId = env.CLOUDFLARE_ACCOUNT_ID;
  if (!accountId) {
    let accounts: { id: string }[];
    try {
      // Two results are enough to rule out automatic selection.
      accounts = JSON.parse(
        await run(
          [...web, "cf", "accounts", "list", "--per-page", "2"],
          { ...env, CLOUDFLARE_API_TOKEN: token },
          true,
        ),
      );
    } catch {
      throw new Error(
        "Unable to list Cloudflare accounts. Check credentials or set CLOUDFLARE_ACCOUNT_ID",
      );
    }
    if (!Array.isArray(accounts) || accounts.length !== 1)
      throw new Error(
        "Set CLOUDFLARE_ACCOUNT_ID to select an account; automatic selection requires exactly one accessible account",
      );
    accountId = accounts[0]?.id;
  }
  if (!accountId || !/^[a-f0-9]{32}$/i.test(accountId))
    throw new Error("Invalid Cloudflare account ID");
  return { accountId, token };
}
