# syntax=docker/dockerfile:1
# OTA dashboard (Next.js standalone). Build from the repo root:
#   docker build -f dashboard/Dockerfile --build-arg NEXT_PUBLIC_OTA_API_URL=https://api.example .
FROM node:26-slim AS build
RUN npm install -g pnpm@11.13.0
WORKDIR /repo
COPY . .
ARG NEXT_PUBLIC_OTA_API_URL
ENV NEXT_PUBLIC_OTA_API_URL=${NEXT_PUBLIC_OTA_API_URL} NEXT_TELEMETRY_DISABLED=1
RUN test -n "$NEXT_PUBLIC_OTA_API_URL" || (echo "NEXT_PUBLIC_OTA_API_URL build arg is required" && exit 1)
RUN pnpm install --frozen-lockfile --filter @ota/dashboard... \
 && pnpm --filter @ota/dashboard build

FROM node:26-slim
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /repo/dashboard/.next/standalone ./
COPY --from=build --chown=node:node /repo/dashboard/.next/static ./dashboard/.next/static
USER node
EXPOSE 3000
CMD ["node", "dashboard/server.js"]
