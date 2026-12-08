#!/bin/sh
# Compacts ("vacuums") SeaweedFS volumes on a cron schedule, the way the SeaweedFS wiki runs maintenance in Docker
# Swarm: `weed shell` from a separate container. The master's own sweep only compacts volumes above 30% deleted data;
# this job reclaims the space below that at a quiet time of day.
set -e

SCHEDULE="${SEAWEEDFS_VACUUM_SCHEDULE:-0 3 * * *}"

# busybox crond starts jobs without the container's environment
cat > /etc/seaweedfs-vacuum.env <<EOF
THRESHOLD='${SEAWEEDFS_VACUUM_GARBAGE_THRESHOLD:-0.15}'
MASTER='${SEAWEEDFS_MASTER:-seaweedfs:9333}'
LOKI_URL='${LOKI_URL:-}'
MAX_ATTEMPTS='${SEAWEEDFS_VACUUM_MAX_ATTEMPTS:-5}'
TIMEOUT_SECONDS=82800 # 23 h, so a run never overlaps the next day's
EOF

cat > /usr/local/bin/seaweedfs-vacuum <<'EOF'
#!/bin/sh
. /etc/seaweedfs-vacuum.env

# Logs one line, and pushes it to Loki (job="seaweedfs-vacuum") when LOKI_URL is set.
report() {
  level=$1
  message="seaweedfs-vacuum $2"
  echo "$(date) $message"
  [ -n "$LOKI_URL" ] || return 0
  json_message=$(printf '%s' "$message" | tr '\n\t' '  ' | sed 's/\\/\\\\/g; s/"/\\"/g')
  body="{\"streams\":[{\"stream\":{\"job\":\"seaweedfs-vacuum\",\"level\":\"$level\"},\"values\":[[\"$(date +%s)000000000\",\"$json_message\"]]}]}"
  status=$(curl -s -m 10 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -X POST \
    --data-raw "$body" "$LOKI_URL/loki/api/v1/push") || true
  [ "$status" = 204 ] || echo "$(date) seaweedfs-vacuum: pushing to Loki failed (HTTP ${status:-none})"
}

report info "started (threshold $THRESHOLD)"

deadline=$(($(date +%s) + TIMEOUT_SECONDS))
attempt=1

while [ "$attempt" -le "$MAX_ATTEMPTS" ]; do
  remaining_timeout=$((deadline - $(date +%s)))
  if [ "$remaining_timeout" -le 0 ]; then
    report error "FAILED: did not finish within $TIMEOUT_SECONDS s"
    exit
  fi

  # weed shell waits forever for an unreachable master and exits 0 on SIGTERM, hence SIGKILL; a real compaction of
  # many volumes can take hours.
  # It also exits 0 when a command fails, so look for an error in its output.
  if ! output=$(echo "lock; volume.vacuum -garbageThreshold=$THRESHOLD; unlock" |
    timeout -s KILL "$remaining_timeout" weed shell -master="$MASTER" 2>&1); then
    echo "$output" | tail -n 5
    report error "FAILED: weed shell failed or did not finish within $TIMEOUT_SECONDS s: $(echo "$output" | tail -n 1)"
    exit
  fi
  if echo "$output" | grep -qi "error"; then
    echo "$output" | grep -i "error"
    report error "FAILED: $(echo "$output" | grep -i -m 1 "error")"
    exit
  fi

  # volume.vacuum also returns without an error when it stops early, e.g. when a volume server re-registers with the
  # master during the run, so count the volumes it should have compacted. Read-only volumes are skipped by design; the
  # 0.01 margin covers the small difference between this ratio and the one the volume server computes. The master
  # learns the new volume sizes only with the next heartbeats, hence the wait.
  sleep 30
  remaining=$(echo "volume.list" | timeout -s KILL 300 weed shell -master="$MASTER" 2>&1 | awk -v t="$THRESHOLD" '
    /^ *volume Id:/ {
      listed++
      size = $0; sub(/.*Size:/, "", size); sub(/,.*/, "", size)
      deleted = $0; sub(/.*DeletedByteCount:/, "", deleted); sub(/,.*/, "", deleted)
      if ($0 ~ /ReadOnly:false/ && size > 0 && deleted / size >= t + 0.01) left++
    }
    END { if (listed) print left + 0 }')
  if [ -z "$remaining" ]; then
    report error "FAILED: could not list the volumes after the run"
    exit
  fi
  if [ "$remaining" -eq 0 ]; then
    if [ "$attempt" -gt 1 ]; then
      report info "ok (attempt $attempt/$MAX_ATTEMPTS)"
    else
      report info "ok"
    fi
    exit
  fi
  if [ "$attempt" -lt "$MAX_ATTEMPTS" ]; then
    report info "retrying ($attempt/$MAX_ATTEMPTS): $remaining volumes still above threshold $THRESHOLD"
  fi
  attempt=$((attempt + 1))
done

report error "FAILED: $remaining volumes still above threshold $THRESHOLD after $MAX_ATTEMPTS attempts"
EOF
chmod +x /usr/local/bin/seaweedfs-vacuum

# crond runs as PID 1, so its jobs reach the container log through /proc/1/fd/1.
echo "${SCHEDULE} /usr/local/bin/seaweedfs-vacuum > /proc/1/fd/1 2>&1" | crontab -
. /etc/seaweedfs-vacuum.env
echo "seaweedfs-vacuum: '${SCHEDULE}' (TZ=${TZ:-UTC}), garbage threshold ${THRESHOLD}, max attempts ${MAX_ATTEMPTS}, master ${MASTER}, Loki ${LOKI_URL:-off}"
exec crond -f -l 8
