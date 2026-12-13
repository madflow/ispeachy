import { createAuth } from "../../packages/auth/src/index";
import type { fixture } from "./database";
import { secret, email, password, origin } from "./constants";
export async function authenticated(store: ReturnType<typeof fixture>) {
  const config = { secret, url: origin, adminEmail: email };
  await createAuth(store.db, { ...config, bootstrap: true }).api.signUpEmail({
    body: { email, password, name: "Admin" },
  });
  const auth = createAuth(store.db, config);
  const response = await auth.handler(
    new Request(config.url + "/api/auth/sign-in/email", {
      method: "POST",
      headers: { "content-type": "application/json", origin: config.url },
      body: JSON.stringify({ email, password }),
    }),
  );
  if (!response.ok) throw new Error(await response.text());
  const cookie = response.headers
    .getSetCookie()
    .map((s) => s.split(";")[0])
    .join("; ");
  return { auth, cookie };
}
