# syntax=docker/dockerfile:1
# UnInvited dashboard image. Build: docker build -t uninvited-dashboard:local .
# Two stages: build compiles every workspace package, run installs prod dependencies only.

FROM node:24-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/authority/package.json packages/authority/
COPY packages/gateway/package.json packages/gateway/
COPY packages/demo-servers/package.json packages/demo-servers/
COPY packages/scenarios/package.json packages/scenarios/
COPY packages/test-setup/package.json packages/test-setup/
COPY spikes/package.json spikes/
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/dashboard-server/package.json apps/dashboard-server/
RUN pnpm install --frozen-lockfile
COPY packages packages
COPY apps apps
RUN pnpm -r build

FROM node:24-slim AS run
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && useradd --create-home --shell /usr/sbin/nologin app
WORKDIR /repo
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/authority/package.json packages/authority/
COPY packages/gateway/package.json packages/gateway/
COPY packages/demo-servers/package.json packages/demo-servers/
COPY packages/scenarios/package.json packages/scenarios/
COPY apps/dashboard-server/package.json apps/dashboard-server/
# Workspace manifests the filter does not install, kept so the lockfile importers all exist.
COPY packages/test-setup/package.json packages/test-setup/
COPY apps/dashboard/package.json apps/dashboard/
COPY spikes/package.json spikes/
RUN pnpm install --frozen-lockfile --prod --filter @uninvited/dashboard-server...
COPY --from=build /repo/packages/core/dist packages/core/dist
COPY --from=build /repo/packages/authority/dist packages/authority/dist
COPY --from=build /repo/packages/gateway/dist packages/gateway/dist
COPY --from=build /repo/packages/demo-servers/dist packages/demo-servers/dist
COPY --from=build /repo/packages/demo-servers/servers packages/demo-servers/servers
COPY --from=build /repo/packages/scenarios/dist packages/scenarios/dist
COPY --from=build /repo/apps/dashboard-server/dist apps/dashboard-server/dist
COPY --from=build /repo/apps/dashboard/dist apps/dashboard/dist
ENV HOST=0.0.0.0 PORT=8080 NODE_ENV=production
# ALLOWED_HOSTS is not set here: the server refuses to start until the operator sets it.
# Hosted mode (HOSTED_MODE=1) also needs UNINVITED_MASTER_KEY at run time. No key is baked into the image.
# DATA_DIR is the hosted SQLite directory; mount a persistent disk here and set DATA_PERSISTENT=1.
ENV DATA_DIR=/data
RUN mkdir -p /data && chown app:app /data
USER app
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node","apps/dashboard-server/dist/main.js"]
