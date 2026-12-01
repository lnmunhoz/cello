# The board's server (`cello start`) for a machine of your own, such as a home server behind Caddy
# (CEL-237, docs/self-hosting.md). One binary: the CLI with the web app built in, as `bun run build` in
# apps/cli makes it. Build from the repo root, which .dockerignore keeps small:
#   docker build -f docker/server.Dockerfile --build-arg CELLO_BUILD_COMMIT=$(git rev-parse --short HEAD) .
# TARGETARCH picks the binary's machine: amd64 for the box, arm64 for a Mac's OrbStack. The build stage
# runs on the builder's own platform and cross-compiles, so a foreign arch needs no emulation.

FROM --platform=$BUILDPLATFORM oven/bun:1.4.4 AS build
ARG TARGETARCH
# The commit the build records; the context has no .git (apps/server/src/build/git.ts).
ARG CELLO_BUILD_COMMIT=""
ENV CELLO_BUILD_COMMIT=$CELLO_BUILD_COMMIT ELECTRON_SKIP_BINARY_DOWNLOAD=1
WORKDIR /src
COPY . .
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile
RUN case "$TARGETARCH" in amd64) arch=x64 ;; arm64) arch=arm64 ;; *) echo "unsupported architecture: $TARGETARCH" >&2; exit 1 ;; esac; \
    cd apps/cli && bun run build --outfile /out/cello --target "bun-linux-$arch" --flavor release

FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --uid 1000 --create-home cello \
 && install -d -o cello -g cello /data
COPY --from=build /out/cello /usr/local/bin/cello
USER cello
ENV CELLO_DATA_DIR=/data CELLO_HOST=0.0.0.0
EXPOSE 4747
ENTRYPOINT ["cello"]
CMD ["start"]
