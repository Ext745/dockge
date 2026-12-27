############################################
# Healthcheck Binary
############################################
FROM ghcr.io/darthrater78/dockge:build-healthcheck@sha256:4e310ebaba4427578205f8b42bb775909d2aad906c433be68e7c0333779dee1d AS build_healthcheck

############################################
# Node.js binary, newer than the one in the base image (same Debian release)
# Remove this stage once the base image ships this version or later
############################################
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS node

############################################
# Build
############################################
# Pinned by digest: bump after each docker-base.yml run (Dependabot proposes it weekly)
FROM ghcr.io/darthrater78/dockge:base@sha256:9cae8f11aa29a9642e8ae471eff84457c12a1e1ae963cae54d84738517439dc4 AS build
WORKDIR /app
COPY --chown=node:node  ./package.json ./package.json
COPY --chown=node:node  ./package-lock.json ./package-lock.json
RUN npm ci --omit=dev

############################################
# ⭐ Main Image
############################################
FROM ghcr.io/darthrater78/dockge:base@sha256:9cae8f11aa29a9642e8ae471eff84457c12a1e1ae963cae54d84738517439dc4 AS release
WORKDIR /app
# Debian security updates published since the base image was built, and no npm/npx/corepack:
# Dockge never runs them, and the copy bundled with Node carries its own CVEs
RUN apt-get update && apt-get upgrade --yes --no-install-recommends \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
       /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
COPY --from=node /usr/local/bin/node /usr/local/bin/node
# App files stay root-owned, so the user Dockge switches to (PUID) can't modify the code root starts
COPY --from=build_healthcheck /app/extra/healthcheck /app/extra/healthcheck
COPY --from=build /app/node_modules /app/node_modules
COPY . .
RUN mkdir ./data && chmod 755 ./extra/entrypoint.sh


# It is just for safe, as by default, it is disabled in the latest Node.js now.
# Read more:
# - https://github.com/sagemathinc/cocalc/issues/6963
# - https://github.com/microsoft/node-pty/issues/630#issuecomment-1987212447
ENV UV_USE_IO_URING=0

VOLUME /app/data
EXPOSE 5001
HEALTHCHECK --interval=60s --timeout=30s --start-period=60s --retries=5 CMD extra/healthcheck
# Starts as root unless `user:` is set; with PUID/PGID it fixes folder ownership and drops to that user
ENTRYPOINT ["/usr/bin/dumb-init", "--", "/app/extra/entrypoint.sh"]
CMD ["tsx", "./backend/index.ts"]
