# One file, five targets: api, worker, web, migrate and backup.
FROM node:24-alpine AS build
WORKDIR /repo
RUN npm install --global pnpm@12.29.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/core/package.json packages/core/
COPY packages/database/package.json packages/database/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm -r build \
 && pnpm --filter @paysync/api deploy --prod --legacy /out/api \
 && pnpm --filter @paysync/worker deploy --prod --legacy /out/worker \
 && pnpm --filter @paysync/database deploy --legacy /out/database

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
# Nothing here installs packages at run time, so the tools that could are removed.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /opt/yarn* /usr/local/bin/yarn*
USER node

FROM runtime AS api
COPY --from=build --chown=root:root /out/api ./
EXPOSE 4100
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s CMD ["node", "-e", "fetch('http://127.0.0.1:4100/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/server.js"]

FROM runtime AS worker
COPY --from=build --chown=root:root /out/worker ./
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s CMD ["node", "-e", "fetch('http://127.0.0.1:4101').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]

FROM runtime AS web
COPY --from=build --chown=root:root /repo/apps/web/.next/standalone ./
COPY --from=build --chown=root:root /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=root:root /repo/apps/web/public ./apps/web/public
ENV PORT=3100 HOSTNAME=0.0.0.0
EXPOSE 3100
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s CMD ["node", "-e", "fetch('http://127.0.0.1:3100/login').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "apps/web/server.js"]

FROM node:24-alpine AS migrate
RUN apk add --no-cache openssl
WORKDIR /app
COPY --from=build /out/database ./
USER node
CMD ["sh", "-c", "node node_modules/prisma/build/index.js migrate deploy && node roles.mjs"]

# The same major version as the server, or pg_dump refuses.
FROM postgres:16-alpine AS backup
RUN apk add --no-cache age && install -d -o postgres -g postgres -m 700 /backups
COPY --chmod=755 deploy/backup.sh /usr/local/bin/backup.sh
USER postgres
VOLUME /backups
HEALTHCHECK --interval=5m --timeout=10s --start-period=10m --start-interval=10s CMD ["backup.sh", "check"]
ENTRYPOINT []
CMD ["backup.sh"]
