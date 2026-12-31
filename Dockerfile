# The server runs its TypeScript directly. Only the web app is built.
FROM node:26.15.1-trixie-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY vite.config.ts ./
COPY src/shared ./src/shared
COPY src/web ./src/web
RUN npm run build

FROM node:26.15.1-trixie-slim AS packages
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:26.15.1-trixie-slim
# SSH sends copies to another Git server. The wrapper lets it run as a user the image has no name for.
RUN apt-get update && apt-get install -y --no-install-recommends git openssh-client libnss-wrapper && rm -rf /var/lib/apt/lists/* \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /opt/yarn-* /usr/local/bin/yarn* \
  && mkdir /vault /state /notes /backup && chown node:node /vault /state /backup
LABEL org.opencontainers.image.source=https://github.com/apharp/branchmark
WORKDIR /app
COPY --from=packages /app/node_modules ./node_modules
# Files may be private to their owner on the host, but any user can run the container.
COPY --chmod=755 package.json ./
COPY --chmod=755 src/server ./src/server
COPY --chmod=755 src/shared ./src/shared
COPY --chmod=755 --from=web /app/dist/web ./dist/web
ENV NODE_ENV=production VAULT_ROOT=/vault STATE_ROOT=/state HOST=0.0.0.0 PORT=8080
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=1s \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/readyz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "src/server/main.ts"]
