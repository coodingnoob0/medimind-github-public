# Debian-based (not Alpine) so bcrypt's prebuilt glibc binaries work.
FROM node:24-bookworm-slim
WORKDIR /app
# libcurl4 is needed by the mongod binary mongodb-memory-server runs in tests.
RUN apt-get update && apt-get install -y --no-install-recommends libcurl4 \
  && rm -rf /var/lib/apt/lists/*
# Run as the image's non-root "node" user (uid 1000) so files written into
# the bind mount (lock files, logs) aren't root-owned on the host.
RUN chown node:node /app
USER node
COPY --chown=node:node package*.json ./
RUN npm ci
COPY --chown=node:node . .
EXPOSE 4000
CMD ["npm", "run", "dev"]
