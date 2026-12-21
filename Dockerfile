# Debian 13 (Trixie), Node Current; pinned multi-platform image.
FROM node:26.12.1-trixie-slim@sha256:94816674c62774da0d099a947bf4613b9e1972a2733abd0d0cd80e795f8411d0 AS base
WORKDIR /app
# Inherited by dependency, build, development and runtime stages.
ENV DO_NOT_TRACK=1 WRANGLER_SEND_ERROR_REPORTS=false
RUN npm install --global pnpm@12.15.0

FROM base AS dependencies
# Native SQLite can fall back to compilation when no prebuilt binary is available.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY . .
RUN --mount=type=cache,id=ispeachy-pnpm,target=/pnpm/store \
 pnpm install --frozen-lockfile --store-dir /pnpm/store

FROM dependencies AS development
RUN mkdir -p /app/data && chown -R node:node /app
USER node
ENV NODE_ENV=development PORT=3000 DATABASE_PATH=/app/data/ispeachy.sqlite
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=5s --start-period=60s --retries=12 \
 CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["pnpm", "dev", "--host", "0.0.0.0"]

FROM dependencies AS agent-package
RUN pnpm --filter @ispeachy/agent build

FROM base AS agent-runtime
COPY --from=agent-package --chown=node:node /app/apps/agent/dist /app
RUN mkdir -p /app/data && chown node:node /app/data && chmod 700 /app/data
USER node
ENV NODE_ENV=production AGENT_STATE_DIR=/app/data
VOLUME ["/app/data"]
HEALTHCHECK --interval=15s --timeout=5s --start-period=45s --retries=3 \
 CMD node --import tsx src/cli.ts health
ENTRYPOINT ["node", "--import", "tsx", "src/cli.ts"]
CMD ["run"]

# Optional Linux ICMP packaging only. Never enabled by the standard agent image.
FROM agent-runtime AS agent-icmp-runtime
USER root
RUN apt-get update && apt-get install -y --no-install-recommends iputils-ping libcap2-bin \
 && chmod u-s /usr/bin/ping \
 && (setcap -r /usr/bin/ping || test -z "$(getcap /usr/bin/ping)") \
 && rm -rf /var/lib/apt/lists/*
USER node

FROM dependencies AS build
RUN ISPEACHY_TARGET=node pnpm --filter @ispeachy/web build \
 && pnpm --filter @ispeachy/docs build \
 && cp -r apps/docs/.vitepress/dist apps/web/dist/client/docs

FROM base AS runtime
COPY --from=build --chown=node:node /app /app
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV NODE_ENV=production PORT=3000 DATABASE_PATH=/app/data/ispeachy.sqlite
EXPOSE 3000
VOLUME ["/app/data"]
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=6 \
 CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["sh", "-c", "pnpm db:migrate && pnpm bootstrap && exec node apps/web/server.ts"]
