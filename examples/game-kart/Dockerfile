# The world server: `pnpm build` writes dist-server/server.mjs first (one bundle, workspace packages and Jolt included).
FROM node:24-bookworm-slim

WORKDIR /app
# node-datachannel's prebuilt binary for this platform; the bundle imports it at runtime.
RUN npm install --omit=dev --no-audit --no-fund node-datachannel@0.32.3 \
    && npm cache clean --force

# The bundle reads ../tracks beside its own folder.
COPY dist-server/server.mjs ./dist-server/server.mjs
COPY tracks ./tracks

ENV NODE_ENV=production PORT=8080
USER node
STOPSIGNAL SIGTERM
EXPOSE 8080
CMD ["node", "dist-server/server.mjs"]
