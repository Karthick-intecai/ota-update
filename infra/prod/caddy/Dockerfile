# syntax=docker/dockerfile:1
# Front door of the production stack: Caddy plus the static docs site. Build from the repo root:
#   docker build -f infra/prod/caddy/Dockerfile .
FROM node:26-slim AS docs
WORKDIR /repo
COPY docs-site/package.json docs-site/
RUN cd docs-site && npm install --no-audit --no-fund
COPY docs-site docs-site
COPY cli/README.md cli/
COPY server/README.md server/
COPY sdk/react-native/README.md sdk/react-native/
COPY dashboard/README.md dashboard/
RUN cd docs-site && npx vitepress build

FROM caddy:2
COPY infra/prod/caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=docs /repo/docs-site/.vitepress/dist /srv/docs
