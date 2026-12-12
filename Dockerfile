# The image of the public deploy (#18). One Node service serves the API under /v1 and the web
# build on the same origin. The README, section "Deploy", gives the host and the variables.

# Stage 1: install every dependency and build apps/web/dist and apps/api/dist.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY apps/api apps/api
COPY apps/web apps/web
RUN npm run build

# Stage 2: the runtime dependencies, the two builds, the migrations and the shared dataset.
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev \
  && npm install -g opencode-ai@1.19.6 \
  && npm cache clean --force \
  && mkdir -p /home/node/.local /home/node/.config /home/node/.cache \
  && chown -R node:node /home/node
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/web/dist apps/web/dist
COPY apps/api/migrations apps/api/migrations
COPY data data
USER node
EXPOSE 3000

# With DATABASE_URL, apply the missing migrations first. If a migration fails, the server does
# not start, and the host keeps the previous deploy.
CMD ["sh", "-c", "if [ -n \"$DATABASE_URL\" ]; then node apps/api/dist/db/migrate-cli.js up || exit 1; fi; exec node apps/api/dist/server.js"]
