# syntax=docker/dockerfile:1

# Begin from base image
FROM node:24-bookworm-slim

# Install curl, the certificates for HTTPS, and pnpm
RUN apt-get update \
 && apt-get install --yes --no-install-recommends curl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && npm install --global pnpm@11.25.0

# Set working directory
WORKDIR /app

# Copy manifests to resolve workspace dependency graph
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc* ./
COPY apps/worker/package.json apps/worker/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/eslint-config/package.json packages/eslint-config/package.json
COPY packages/typescript-config/package.json packages/typescript-config/package.json

# Install all workspace dependencies
RUN pnpm install --frozen-lockfile

# Let Atlas run migrations from this image
RUN chmod 755 packages/db/node_modules/@ariga/atlas/atlas

# Copy the workspace sources
COPY . .

# Build the database package, then the worker that imports it
RUN pnpm --filter @repo/db build
RUN pnpm --filter worker build

# Define environment variables
ENV NODE_ENV=production

# Drop root privileges
USER node

# Document listening port
EXPOSE 3001

# Launch the compiled worker with Node
CMD ["node", "apps/worker/dist/worker.js"]
