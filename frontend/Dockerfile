FROM node:24-bookworm-slim
WORKDIR /app
# Run as the image's non-root "node" user (uid 1000) so files written into
# the bind mount (lock files, logs) aren't root-owned on the host.
RUN chown node:node /app
USER node
COPY --chown=node:node package*.json ./
RUN npm ci
COPY --chown=node:node . .
EXPOSE 5173
CMD ["npm", "run", "dev"]
