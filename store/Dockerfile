# Build from the repository root: docker build -f store/Dockerfile .
FROM node:22-alpine AS build
RUN corepack enable
ENV NEXT_TELEMETRY_DISABLED=1 STANDALONE=1
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY bridges bridges
COPY tools/testing tools/testing
COPY store store
RUN pnpm install --frozen-lockfile --filter @agentpe/store... && pnpm --filter @agentpe/store build

FROM node:22-alpine
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build /app/store/.next/standalone ./
COPY --from=build /app/store/.next/static store/.next/static
USER node
CMD ["node", "store/server.js"]
