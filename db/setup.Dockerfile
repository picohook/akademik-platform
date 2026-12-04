# One-shot install/upgrade container for the turnkey compose file.
# Build context is the repository root (see db/setup.Dockerfile.dockerignore).
FROM node:22-alpine

WORKDIR /repo/spike/app
COPY spike/app/package.json spike/app/package-lock.json ./
RUN npm ci --omit=dev

WORKDIR /repo
COPY db/schema.sql db/migrate.mjs db/setup.mjs ./db/
COPY db/migrations ./db/migrations

CMD ["node", "db/setup.mjs"]
