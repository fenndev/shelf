# Shelf web app: Node only. Reads the index shelf-crawler publishes (mount the shared data directory at /app/data).
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
# --ignore-scripts: better-sqlite3 ships prebuilt binaries for linux-x64/arm64, but its binding.gyp makes npm run node-gyp,
# which needs Python and a compiler that node:22-slim lacks. Nothing else in the tree has an install script.
RUN npm ci --no-audit --no-fund --ignore-scripts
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
