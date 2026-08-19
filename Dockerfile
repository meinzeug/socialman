# syntax=docker/dockerfile:1.7

ARG NODE_IMAGE=node:22.23.2-alpine3.24

FROM ${NODE_IMAGE} AS build
WORKDIR /app
ARG NEXT_PUBLIC_API_BASE_URL=http://localhost:3001
ARG NEXT_PUBLIC_DEMO_MODE=false
ARG NEXT_PUBLIC_MEDIA_ORIGIN=http://localhost:9000
ENV NEXT_PUBLIC_API_BASE_URL=${NEXT_PUBLIC_API_BASE_URL}
ENV NEXT_PUBLIC_DEMO_MODE=${NEXT_PUBLIC_DEMO_MODE}
ENV NEXT_PUBLIC_MEDIA_ORIGIN=${NEXT_PUBLIC_MEDIA_ORIGIN}
RUN apk add --no-cache g++ make python3
COPY . .
RUN npm ci --ignore-scripts=false \
  && npm run build

FROM build AS production-dependencies
RUN npm prune --omit=dev

FROM ${NODE_IMAGE} AS server-runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/packages ./packages
USER node

FROM server-runtime AS api
COPY --from=build --chown=node:node /app/apps/api/package.json ./apps/api/package.json
COPY --from=build --chown=node:node /app/apps/api/dist ./apps/api/dist
EXPOSE 3001
CMD ["node", "apps/api/dist/server.js"]

FROM server-runtime AS webhook
COPY --from=build --chown=node:node /app/apps/webhook/package.json ./apps/webhook/package.json
COPY --from=build --chown=node:node /app/apps/webhook/dist ./apps/webhook/dist
EXPOSE 3002
CMD ["node", "apps/webhook/dist/server.js"]

FROM server-runtime AS worker-base
USER root
RUN apk add --no-cache ffmpeg
USER node

FROM worker-base AS worker
COPY --from=build --chown=node:node /app/apps/worker/package.json ./apps/worker/package.json
COPY --from=build --chown=node:node /app/apps/worker/dist ./apps/worker/dist
CMD ["node", "apps/worker/dist/server.js"]

FROM build AS database-tooling
ENV NODE_ENV=development
USER node
CMD ["npm", "run", "db:migrate:deploy"]

FROM ${NODE_IMAGE} AS web
WORKDIR /app
ENV HOSTNAME=0.0.0.0
ENV NODE_ENV=production
ENV PORT=3000
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
WORKDIR /app/apps/web
CMD ["node", "server.js"]
