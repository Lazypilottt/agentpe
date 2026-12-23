# Build from the repository root: docker build -f bridges/ap2/Dockerfile .
FROM node:22-alpine
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY bridges/client bridges/client
COPY bridges/ap2 bridges/ap2
RUN pnpm install --frozen-lockfile --prod --filter @agentpe/ap2...
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8110
USER node
CMD ["node", "bridges/ap2/src/http.ts"]
