FROM node:24-bookworm-slim AS build
WORKDIR /app

COPY . .
RUN npm ci --ignore-scripts --no-audit --no-fund \
    && npm run build \
    && npm prune --omit=dev --ignore-scripts --no-audit --no-fund \
    && mkdir -p /runtime/apps/server /runtime/apps/web /runtime/packages/shared \
    && cp -a node_modules /runtime/ \
    && cp -a apps/server/package.json apps/server/dist /runtime/apps/server/ \
    && cp -a apps/web/package.json apps/web/dist /runtime/apps/web/ \
    && cp -a packages/shared/package.json packages/shared/dist /runtime/packages/shared/ \
    && chmod -R a+rX /runtime

FROM node:24-bookworm-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DB_PATH=/data/nyarsborsen.sqlite

COPY --from=build /runtime/ ./
RUN install -d -m 700 -o node -g node /data

USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then(response => { if (!response.ok) process.exitCode = 1; }).catch(() => { process.exitCode = 1; })"]

CMD ["node", "apps/server/dist/index.js"]
