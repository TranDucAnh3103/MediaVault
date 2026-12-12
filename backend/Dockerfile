FROM golang:1.26-alpine AS builder

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=linux GOARCH=amd64 GOAMD64=v1 go build -trimpath -ldflags="-s -w" -o /out/mediavault ./cmd/mediavault

FROM alpine:3.21

RUN apk add --no-cache ffmpeg ca-certificates tzdata wget \
    && addgroup -g 101 -S mediavault \
    && adduser -u 1000 -S -G mediavault -H -s /sbin/nologin mediavault \
    && mkdir -p /srv/mediavault \
    && chown -R 1000:101 /srv/mediavault \
    && chmod 0750 /srv/mediavault

COPY --from=builder /out/mediavault /usr/local/bin/mediavault

USER 1000:101
WORKDIR /srv/mediavault
EXPOSE 8092

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8092/api/v1/health/live || exit 1

ENTRYPOINT ["/usr/local/bin/mediavault"]
CMD ["serve"]
