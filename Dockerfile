FROM node:22-bookworm-slim

# better-sqlite3 is a native module; install its build tools and gosu for
# correcting persistent-volume ownership before dropping privileges.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ gosu \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY . .

ENV NODE_ENV=production
ENV PORT=10000
ENV DATA_DIR=/app/data
EXPOSE 10000

# The persistent disk is mounted at /app/data. Ensure the non-root app user
# can write the SQLite database and session store there.
CMD ["sh", "-c", "mkdir -p \"$DATA_DIR\" && chown -R node:node \"$DATA_DIR\" && exec gosu node node server.js"]
