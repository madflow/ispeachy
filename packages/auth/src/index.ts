import { apiKey } from "@better-auth/api-key";
import { twoFactor } from "better-auth/plugins/two-factor";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { user, type Database } from "@ispeachy/db";
export type AuthConfig = { secret: string; url: string; adminEmail: string; bootstrap?: boolean };
export function createAuth(db: Database, config: AuthConfig) {
  if (config.secret.length < 32)
    throw new Error("BETTER_AUTH_SECRET must contain at least 32 characters");
  return betterAuth({
    plugins: [
      twoFactor({ issuer: "Ispeachy" }),
      apiKey({
        defaultPrefix: "isp_",
        enableSessionForAPIKeys: false,
        rateLimit: { enabled: true, timeWindow: 60000, maxRequests: 60 },
      }),
    ],
    appName: "Ispeachy",
    baseURL: config.url,
    secret: config.secret,
    database: drizzleAdapter(db, { provider: "sqlite", transaction: false }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: !config.bootstrap,
      requireEmailVerification: false,
      minPasswordLength: 12,
      maxPasswordLength: 128,
    },
    trustedOrigins: [config.url],
    session: { expiresIn: 604800, updateAge: 86400 },
    rateLimit: {
      enabled: !config.bootstrap,
      storage: "database",
      window: 60,
      max: 60,
      customRules: { "/sign-in/email": { window: 60, max: 5 } },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (data) => {
            if (!config.bootstrap || data.email.toLowerCase() !== config.adminEmail.toLowerCase())
              throw new Error("Account creation is disabled");
            if ((await db.select().from(user).limit(1).all()).length)
              throw new Error("Administrator already exists");
            return { data };
          },
        },
      },
    },
  });
}
