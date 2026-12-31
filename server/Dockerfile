# syntax=docker/dockerfile:1
# OTA API server. Build from the repo root: docker build -f server/Dockerfile .
FROM node:26-slim AS build
RUN npm install -g pnpm@11.13.0
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter @ota/server... \
 && pnpm --filter @ota/server build \
 && pnpm --filter @ota/server deploy --prod --legacy /out \
 && cp -r server/drizzle /out/drizzle \
 && cp -r server/clickhouse /out/clickhouse \
 # better-auth's optional peers (next, react, vitest...) are resolved for the whole workspace in the
 # shared lockfile; the server never imports them, so drop them from the runtime copy (~500 MB).
 && cd /out/node_modules/.pnpm \
 && rm -rf next@* @next+* react@* react-dom@* vitest@* @vitest+* vite@* playwright* @playwright+* \
      @rolldown+* rolldown@* @esbuild+* esbuild@* @img+* sharp@* @babel+* jsdom@* typescript@* \
      drizzle-kit@* @types+*

FROM node:26-slim
# bsdiff: the patch worker shells out to it.
RUN apt-get update \
 && apt-get install -y --no-install-recommends bsdiff \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/package.json ./package.json
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/dist ./dist
COPY --from=build --chown=node:node /out/drizzle ./drizzle
COPY --from=build --chown=node:node /out/clickhouse ./clickhouse
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]
