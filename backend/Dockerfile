FROM node:22-bookworm-slim AS build

WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@10.18.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY tsconfig.base.json ./tsconfig.base.json
COPY backend/package.json ./backend/package.json
COPY backend/tsconfig.json ./backend/tsconfig.json
COPY shared/package.json ./shared/package.json
COPY web/package.json ./web/package.json

RUN pnpm install --frozen-lockfile --filter @pb-transporte/backend

COPY backend/src ./backend/src
RUN pnpm --filter @pb-transporte/backend build

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
ENV TRUST_PROXY=false

RUN corepack enable && corepack prepare pnpm@10.18.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json ./backend/package.json
COPY shared/package.json ./shared/package.json
COPY web/package.json ./web/package.json

RUN pnpm install --prod --frozen-lockfile --filter @pb-transporte/backend

COPY --from=build /workspace/backend/dist ./backend/dist

EXPOSE 3000
CMD ["node", "backend/dist/server.js"]
