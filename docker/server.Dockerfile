# The board's server (`cello start`) for a machine of your own, such as a home server behind Caddy
# (CEL-237, docs/self-hosting.md). One binary: the CLI with the web app built in, as `bun run build` in
# apps/cli makes it. Build from the repo root, which .dockerignore keeps small:
#   docker build -f docker/server.Dockerfile --build-arg CELLO_BUILD_COMMIT=$(git rev-parse --short HEAD) .
# TARGETARCH picks the binary's machine: amd64 for the box, arm64 for a Mac's OrbStack. The build stage
# runs on the builder's own platform and cross-compiles, so a foreign arch needs no emulation.

# The repo's first-parent log, so the build history lists what each build brought (CEL-251): the context has
# no .git, so compose passes it as the named context `git` (compose.example.yml). Without one this empty
# stage stands in, the log is empty, and builds list no changes.
FROM scratch AS git
FROM --platform=$BUILDPLATFORM alpine:3.20 AS log
RUN apk add --no-cache git
RUN --mount=type=bind,from=git,target=/repo \
    (git -c safe.directory='*' --git-dir=/repo log --first-parent --max-count=1000 --format='%H%x09%s' HEAD 2>/dev/null || true) > /commits.tsv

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
COPY --from=log /commits.tsv /usr/local/share/cello/commits.tsv
USER cello
ENV CELLO_DATA_DIR=/data CELLO_HOST=0.0.0.0 CELLO_COMMIT_LOG=/usr/local/share/cello/commits.tsv
EXPOSE 4747
ENTRYPOINT ["cello"]
CMD ["start"]
