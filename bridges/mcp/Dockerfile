# Build from the repository root: docker build -f bridges/mcp/Dockerfile .
FROM node:22-alpine
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY bridges/client bridges/client
COPY bridges/mcp bridges/mcp
RUN pnpm install --frozen-lockfile --prod --filter @agentpe/mcp...
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8100
USER node
CMD ["node", "bridges/mcp/src/http.ts"]
