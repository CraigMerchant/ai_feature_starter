# One image with the API and the built web app, served from the same origin.
# Runs on any container platform; see deploy/README.md.
#
#   docker build -t ai-feature-starter .
#   docker run -p 4100:4100 --env-file server/.env -e DOMAINS=shop,funds ai-feature-starter

# --- Build the web app ---
FROM node:22-slim AS web
WORKDIR /app/client
COPY client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
# Empty: the app calls the API on its own origin.
ENV VITE_API_URL=""
# The demo's public address, for link previews, e.g. --build-arg VITE_SITE_URL=https://demo.example.com.
# Railway passes a service variable of the same name to the build.
ARG VITE_SITE_URL=""
ENV VITE_SITE_URL=$VITE_SITE_URL
RUN npm run build

# --- The server, serving the API and the app ---
FROM node:22-slim
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
# tsx runs the TypeScript directly, so dev dependencies are needed.
RUN npm ci --include=dev && npm cache clean --force
COPY server/ ./
COPY --from=web /app/client/dist /app/client/dist

ENV NODE_ENV=production \
    PORT=4100 \
    WEB_DIR=/app/client/dist
# Copied files keep their local permissions, which can be owner-only, so make
# everything readable by the app's user. Document indexes are built into the
# domain folders on first start, so those must be writable too.
RUN chmod -R a+rX /app && chown -R node:node /app/server/src/domains
USER node
EXPOSE 4100
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["npm", "run", "start:container"]
