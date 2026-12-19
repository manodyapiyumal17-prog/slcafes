FROM node:20-bookworm-slim

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev

COPY server.js db.js ./
COPY database ./database
COPY public ./public

ENV NODE_ENV=production
ENV PORT=3000
ENV SEED_DEMO_DATA=false
EXPOSE 3000
CMD ["node", "server.js"]
