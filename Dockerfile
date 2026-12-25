ARG NODE_VERSION=26

FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY vite.config.ts ./
COPY shared ./shared
COPY web ./web
RUN npm run build

FROM --platform=$BUILDPLATFORM node:${NODE_VERSION}-slim AS packages
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --no-audit --no-fund \
  && find node_modules -type f \( -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' -o -name '*.map' -o -iname '*.md' \) -delete \
  && mkdir /data

FROM node:${NODE_VERSION}-slim
ARG VERSION=dev
LABEL org.opencontainers.image.title="Relais" \
  org.opencontainers.image.description="E-Mail-Monitoring für Mailcow und Stalwart" \
  org.opencontainers.image.source="https://github.com/MaximilianGT500/relais" \
  org.opencontainers.image.url="https://lunoxia-studio.de/relais/" \
  org.opencontainers.image.documentation="https://github.com/MaximilianGT500/relais#readme" \
  org.opencontainers.image.version="${VERSION}" \
  org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production \
  HOST=0.0.0.0 \
  PORT=8095 \
  DATA_DIR=/data
WORKDIR /app
COPY --from=packages /app/node_modules ./node_modules
COPY --from=web /app/dist ./dist
COPY package.json ./
COPY shared ./shared
COPY server ./server
COPY --chmod=755 docker/relais docker/entrypoint.sh /usr/local/bin/
COPY --from=packages --chown=node:node /data /data
USER node
EXPOSE 8095
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT || 8095}/healthz`).then((reply) => process.exit(reply.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["entrypoint.sh"]
CMD ["node", "server/index.ts"]
