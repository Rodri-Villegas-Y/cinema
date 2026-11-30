# syntax=docker/dockerfile:1
# Build context: the repository root (needed for the npm workspace layout).
# Debian-based node image: better-sqlite3 ships prebuilt glibc binaries, which
# avoids compiling a native module inside the image.

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY shared/package.json shared/package.json
RUN npm ci --workspace backend --workspace shared
COPY backend backend
COPY shared shared
RUN npm run build --workspace backend

FROM node:22-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json backend/package.json
COPY shared/package.json shared/package.json
RUN npm ci --omit=dev --workspace backend --workspace shared
COPY --from=build /app/backend/dist /app/backend/dist
WORKDIR /app/backend
EXPOSE 8080
CMD ["node", "dist/index.js"]
