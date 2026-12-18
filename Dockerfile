FROM --platform=$BUILDPLATFORM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS builder

WORKDIR /build/web
COPY web/package.json web/bun.lock ./
RUN bun install --frozen-lockfile
COPY ./web ./
COPY ./VERSION /build/VERSION
RUN DISABLE_ESLINT_PLUGIN='true' VITE_REACT_APP_VERSION=$(cat /build/VERSION) bun run build

FROM --platform=$BUILDPLATFORM oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d AS consumer-builder

WORKDIR /build/consumer
COPY consumer/package.json consumer/bun.lock ./
RUN bun install --frozen-lockfile
COPY ./consumer ./
ARG PUBLIC_SITE_NAME
ARG PUBLIC_SITE_DOMAIN
ARG PUBLIC_SITE_TITLE
ARG PUBLIC_SITE_DESCRIPTION
ARG PUBLIC_SITE_LOGO_URL
ARG PUBLIC_DEFAULT_LANGUAGE
RUN bun run build

# Package both frontends for Nginx from the same builds the gateway serves.
FROM builder AS nginx-static
WORKDIR /export
COPY --from=consumer-builder /build/consumer/dist/static ./_factory/static
COPY --from=consumer-builder /build/consumer/dist/favicon.svg ./_factory/favicon.svg
RUN cp -r /build/web/dist/static /build/web/dist/favicon.ico . \
    && find static _factory/static -type f -name '*.map' -delete \
    && chmod -R u=rwX,go=rX static _factory favicon.ico \
    && find static _factory/static -type f -exec sha256sum {} + > /assets.sha256 \
    && grep -Eq '  static/js/index\.[0-9a-f]+\.js$' /assets.sha256 \
    && grep -Eq '  _factory/static/js/index\.[0-9a-f]+\.js$' /assets.sha256 \
    && sha256sum favicon.ico _factory/favicon.svg > /icons.sha256 \
    && tar -czf /assets.tar.gz static _factory favicon.ico

FROM --platform=$BUILDPLATFORM golang:1.26.12-alpine@sha256:d8fb4fff81351d1107e8cf6e1e542e556dcb78bb55e70631c65813e4a4e685dd AS builder2
ENV GO111MODULE=on CGO_ENABLED=0 GOWORK=off

ARG TARGETOS
ARG TARGETARCH
ENV GOOS=${TARGETOS:-linux} GOARCH=${TARGETARCH:-amd64}
ENV GOEXPERIMENT=greenteagc

WORKDIR /build

ADD go.mod go.sum ./
# relaykit, tokenkit and pluginkit are local submodules referenced via replace;
# their go.mod files must be present for go mod download to resolve the main
# module graph.
ADD relaykit/go.mod ./relaykit/go.mod
ADD tokenkit/go.mod ./tokenkit/go.mod
ADD pluginkit/go.mod ./pluginkit/go.mod
RUN go mod download

COPY . .
COPY --from=builder /build/web/dist ./web/dist
RUN go build -pgo="$(go list -m -f '{{.Dir}}' github.com/MoeForge/moejs)/default.pgo" -ldflags "-s -w -X 'github.com/QuantumNous/new-api/common.Version=$(cat VERSION)'" -o new-api

FROM debian:bookworm-slim@sha256:f06537653ac770703bc45b4b113475bd402f451e85223f0f2837acbf89ab020a

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata libasan8 wget \
    && rm -rf /var/lib/apt/lists/* \
    && update-ca-certificates

COPY --from=builder2 /build/new-api /
COPY --from=consumer-builder /build/consumer/dist /opt/new-api/consumer
ENV CONSUMER_FRONTEND_DIR=/opt/new-api/consumer
COPY --from=nginx-static /assets.tar.gz /assets.sha256 /icons.sha256 /opt/new-api/
# The external Nginx deployment opts in on the app service only.
COPY --chmod=755 deploy/nginx-static/entrypoint.sh /opt/new-api/entrypoint.sh
COPY LICENSE NOTICE THIRD-PARTY-LICENSES.md /licenses/
EXPOSE 3000
WORKDIR /data
ENTRYPOINT ["/new-api"]
