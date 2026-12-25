# syntax=docker/dockerfile:1.7
# Multi-stage dual-arch (linux/amd64, linux/arm64) Dockerfile for DooTask Timesheet
# Build context: ./src

# Stage 1: Build React 19 + Vite 7 + Tailwind v4 SPA frontend (runs natively on host arch)
FROM --platform=$BUILDPLATFORM node:22-slim AS frontend-builder

WORKDIR /build/frontend

RUN npm install -g pnpm@10

COPY frontend/package.json frontend/pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile || pnpm install

COPY frontend/ ./
RUN pnpm build

# Stage 2: Build 100% MoonBit 1.0 Native single-binary backend (target arch: amd64 / arm64)
FROM debian:bookworm-slim AS backend-builder

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    git \
    ca-certificates \
    build-essential \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL https://cli.moonbitlang.com/install/unix.sh | bash
ENV PATH="/root/.moon/bin:${PATH}"

WORKDIR /build

COPY packages/ ./packages/
COPY backend/ ./backend/

WORKDIR /build/backend

RUN moon update && moon build --target native --release cmd/server && \
    BIN="$(find _build/native/release -path '*/cmd/server/server.exe' -o -path '*/cmd/server/server' | head -n 1)" && \
    test -n "$BIN" && \
    cp "$BIN" /build/server && \
    strip /build/server && \
    chmod +x /build/server

# Stage 3: Minimal distroless runtime image
FROM gcr.io/distroless/cc-debian12 AS runner

WORKDIR /app

COPY --from=backend-builder /build/server /app/server
COPY --from=frontend-builder /build/frontend/dist /app/public

ENV PORT=3000 \
    DATA_DIR=/app/data \
    STATIC_DIR=/app/public \
    DOOTASK_SERVER=http://nginx

EXPOSE 3000

ENTRYPOINT ["/app/server"]
