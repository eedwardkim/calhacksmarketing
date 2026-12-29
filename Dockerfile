# Targets: `web` (long-running server) and `worker` (one-shot; also runs migrations). No build secrets.
# `edge-dev` is the local Workers simulator of the Compose file and is never published.
#
# One optional build argument, which is public: GIT_SHA, the full commit id. Every release image needs it
# (docs/deploy/provision.md), because attribution runs record it. Local builds leave it empty, which the app
# reads as unset. Never default it to a placeholder: the app refuses to serve with one.

FROM node:22-slim AS manifests
WORKDIR /src
COPY . .
# Later stages copy /manifests, whose checksum changes only with a manifest, so source edits keep the installs cached.
RUN mkdir /manifests \
  && cp package.json pnpm-lock.yaml pnpm-workspace.yaml /manifests/ \
  && find apps packages -name package.json -exec cp --parents -t /manifests {} +

FROM node:22-slim AS pnpm
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 npm_config_store_dir=/pnpm/store
WORKDIR /app
COPY --from=manifests /manifests ./
RUN corepack enable && corepack install

FROM pnpm AS workspace
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile
COPY . .

FROM workspace AS web-build
# `next start` would need TypeScript and the SWC compiler to read next.config.ts, so the image ships a compiled copy.
RUN mkdir -p apps/web/public \
  && pnpm build \
  && rm -rf apps/web/.next/cache \
  && pnpm exec esbuild apps/web/next.config.ts --format=esm --outfile=apps/web/next.config.mjs

# next build bundles the workspace packages, so only the web app's own dependencies are installed. The optional
# ones are the SWC compiler binaries and a test-runner peer, both unused after the build.
FROM pnpm AS web-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
  pnpm install --frozen-lockfile --prod --no-optional --filter @waggle/web

FROM pnpm AS worker-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
  pnpm install --frozen-lockfile --prod --filter '@waggle/worker...'

FROM worker-deps AS worker-files
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/worker apps/worker
RUN pnpm --filter '@waggle/worker...' exec sh -c 'mkdir -p "/out$PWD" && cp -a . "/out$PWD"' \
  && cp tsconfig.base.json /out/app/

FROM workspace AS edge-dev
# workerd refuses to start without a system CA bundle, which the slim image lacks; Node carries its own copy.
RUN mkdir -p /etc/ssl/certs \
  && node -p "require('node:tls').rootCertificates.join('\n')" > /etc/ssl/certs/ca-certificates.crt \
  && install -d -o 1000 -g 1000 apps/edge/.wrangler
WORKDIR /app/apps/edge
USER 1000:1000
ENV WRANGLER_SEND_METRICS=false CLOUDFLARE_CF_FETCH_ENABLED=false
CMD ["node_modules/.bin/wrangler", "dev", "src/index.ts", "--local", "--ip", "0.0.0.0", "--port", "8787", "--compatibility-date", "2026-12-01"]

FROM node:22-slim AS worker
ENV NODE_ENV=production WORKER_POOL_MAX=4
COPY --from=worker-deps /app/node_modules /app/node_modules
COPY --from=worker-files /out/app /app
COPY NOTICE /app/
WORKDIR /app/apps/worker
ARG GIT_SHA=""
ENV GIT_SHA=${GIT_SHA}
USER 1000:1000
CMD ["node", "--import", "tsx", "src/main.ts"]

FROM node:22-slim AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 DB_POOL_MAX=6
COPY --from=web-deps /app/node_modules /app/node_modules
COPY NOTICE /app/
WORKDIR /app/apps/web
COPY --from=web-deps /app/apps/web/node_modules node_modules
COPY --from=web-build /app/apps/web/package.json /app/apps/web/next.config.mjs ./
COPY --from=web-build /app/apps/web/public public
COPY --from=web-build /app/apps/web/.next .next
RUN install -d -o 1000 -g 1000 .next/cache
ARG GIT_SHA=""
ENV GIT_SHA=${GIT_SHA}
USER 1000:1000
EXPOSE 3000
# Not `pnpm start`: that script unsets worker-only secrets, which would hide a leak from the app's own startup check.
CMD ["node", "node_modules/next/dist/bin/next", "start", "--hostname", "0.0.0.0", "--port", "3000"]
