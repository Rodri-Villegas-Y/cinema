# syntax=docker/dockerfile:1
# Build context: the repository root (npm workspace layout). Debian-based node
# image; better-sqlite3 needs a C++ toolchain when no prebuilt binary matches,
# so the build stage installs python3/make/g++ and the runtime stage reuses the
# compiled node_modules (no toolchain, no re-compile, lean image).

FROM node:22-slim AS build
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY web/package.json web/package.json
COPY shared/package.json shared/package.json
RUN npm ci --workspace backend --workspace web --workspace shared
COPY backend backend
COPY web web
COPY shared shared
RUN npm run build --workspace backend
RUN npm run build --workspace web
# Drop dev-only packages (vite, tsx, vitest, typescript, ...) before copying
# node_modules into the runtime image.
RUN npm prune --omit=dev

FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/backend/package.json /app/backend/package.json
COPY --from=build /app/backend/dist /app/backend/dist
COPY --from=build /app/web/dist /app/web/dist
ENV WEB_DIST_DIR=/app/web/dist
WORKDIR /app/backend
EXPOSE 8080
CMD ["node", "dist/index.js"]
