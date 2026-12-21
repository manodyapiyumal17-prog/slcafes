FROM node:20-bookworm-slim

ENV NODE_ENV=production \
    PORT=3000 \
    SEED_DEMO_DATA=false

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node server.js db.js ./
COPY --chown=node:node database ./database
COPY --chown=node:node public ./public

USER node
EXPOSE 3000
CMD ["node", "server.js"]
