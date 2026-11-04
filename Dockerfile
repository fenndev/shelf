# Shelf web app: Node only. Reads the index shelf-crawler publishes (mount the shared data directory at /app/data).
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4173 EBOOKS_DB=/app/data/index/books.db SHELF_CRAWLER_URL=http://shelf-crawler:8080
COPY --from=build /app/build ./build
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
EXPOSE 4173
CMD ["node", "build"]
