#!/bin/sh
# Creates the phase-03 buckets and the thumbnails anonymous policy (TD-11).
# The thumbnails bucket grants anonymous s3:GetObject only (read a known key,
# never list); the videos bucket stays private.
set -eu

until mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null 2>&1; do
  echo "waiting for minio..."
  sleep 1
done

mc mb --ignore-existing local/videos
mc mb --ignore-existing local/thumbnails
mc anonymous set-json /init/thumbnails-policy.json local/thumbnails
echo "minio-init done"
