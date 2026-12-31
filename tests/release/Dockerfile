# The tests, run with exactly the Node.js, Git, packages and code of the production image.
ARG IMAGE=branchmark:release
FROM node:26.15.1-trixie-slim AS dev
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM ${IMAGE}
USER root
COPY --from=dev /app/node_modules /tests/node_modules
RUN cp -r /app/src /app/package.json /tests/ && chown -R node:node /tests
WORKDIR /tests
COPY --chown=node:node --chmod=755 vitest.config.ts tsconfig.json ./
COPY --chown=node:node --chmod=755 src/web ./src/web
COPY --chown=node:node --chmod=755 tests ./tests
USER node
ENV NODE_ENV=test
HEALTHCHECK NONE
CMD ["node", "node_modules/vitest/vitest.mjs", "run"]
