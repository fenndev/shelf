# Shelf: web app + crawler in one image. Mount a volume at /app/data (DB, metadata cache, covers).
FROM node:22-trixie-slim AS build
# build tools in case better-sqlite3 / sharp have no prebuilt binary for this platform
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY pipeline/requirements.txt pipeline/
RUN python3 -m venv /venv && /venv/bin/pip install --no-cache-dir -r pipeline/requirements.txt
ENV PATH=/venv/bin:$PATH NODE_ENV=production PORT=3000 HOST=0.0.0.0
COPY --from=build /app/build build
COPY --from=build /app/node_modules node_modules
COPY package.json ./
COPY pipeline pipeline
COPY docker/entrypoint.sh /entrypoint.sh
VOLUME /app/data
EXPOSE 3000
CMD ["/entrypoint.sh"]
