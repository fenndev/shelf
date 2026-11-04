# Shelf web app. Reads the index the crawler (github.com/fenndev/shelf-crawler) writes: mount the shared data directory at /app/data.
FROM node:22-trixie-slim AS build
# compilers for node-gyp, only used when better-sqlite3 / sharp have no prebuilt binary for this platform
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-trixie-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0
COPY --from=build /app/build build
COPY --from=build /app/node_modules node_modules
COPY package.json ./
VOLUME /app/data
EXPOSE 3000
CMD ["node", "build"]
