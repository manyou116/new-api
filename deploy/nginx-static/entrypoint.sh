#!/bin/sh
set -eu

# Opt in only on web replicas with the host's Nginx directory mounted.
# A missing or read-only mount must fail before the gateway serves new HTML.
(
    cd /srv/new-api-static
    mountpoint -q . || { echo "Mount the Nginx static directory at /srv/new-api-static" >&2; exit 1; }
    flock -x -w 60 9
    umask 022
    mkdir -p public/_factory
    if ! (cd public && sha256sum --quiet -c /opt/new-api/assets.sha256 /opt/new-api/icons.sha256) >/dev/null 2>&1; then
        stage=$(mktemp -d .publish.XXXXXXXX)
        trap 'rm -r -- "$stage"' EXIT
        tar --no-same-owner -xzf /opt/new-api/assets.tar.gz -C "$stage"
        # Link complete files on the same volume. Never overwrite an older
        # chunk, even during rollback. A hash collision fails verification.
        cp -aln "$stage/static" public/
        cp -aln "$stage/_factory/static" public/_factory/
        (cd public && sha256sum --quiet --check /opt/new-api/assets.sha256)
        (cd "$stage" && sha256sum --quiet --check /opt/new-api/icons.sha256)
        mv -f "$stage/favicon.ico" public/favicon.ico
        mv -f "$stage/_factory/favicon.svg" public/_factory/favicon.svg
    fi
) 9>/srv/new-api-static/.publish.lock

exec /new-api "$@"
