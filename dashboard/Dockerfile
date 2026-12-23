# Build from the repository root: docker build -f dashboard/Dockerfile .
FROM node:22-alpine AS build
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY bridges/client bridges/client
COPY dashboard dashboard
RUN pnpm install --frozen-lockfile --filter @agentpe/dashboard... && pnpm --filter @agentpe/dashboard build

FROM nginx:1.29-alpine
ENV SWITCH_URL=http://switch:8080 NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1
COPY dashboard/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --from=build /app/dashboard/dist /usr/share/nginx/html
