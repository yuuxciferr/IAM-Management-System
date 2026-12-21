FROM node:24.24.0-alpine AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/contracts/package.json packages/contracts/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY apps/expenses/package.json apps/expenses/
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/web apps/web
RUN npm run build -w @iam/web

FROM caddy:2.11.9-alpine
COPY deploy/gateway/Caddyfile /etc/caddy/Caddyfile
COPY deploy/gateway/demo.caddy /etc/caddy/demo/true.caddy
COPY --from=build /src/apps/web/dist /srv/console
# Unprivileged port, so the file capability that lets caddy bind low ports is not needed.
RUN setcap -r /usr/bin/caddy && install -d -o 1000 -g 1000 /data /config
USER 1000:1000
HEALTHCHECK --interval=10s --timeout=3s --retries=6 CMD nc -z 127.0.0.1 8443
