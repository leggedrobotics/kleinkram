#!/bin/sh
# Compacts ("vacuums") SeaweedFS volumes on a cron schedule, the way the SeaweedFS wiki runs maintenance in Docker
# Swarm: `weed shell` from a separate container. The master's own sweep only compacts volumes above 30% deleted data;
# this job reclaims the space below that at a quiet time of day.
set -e

SCHEDULE="${SEAWEEDFS_VACUUM_SCHEDULE:-0 3 * * *}"
THRESHOLD="${SEAWEEDFS_VACUUM_GARBAGE_THRESHOLD:-0.15}"
MASTER="${SEAWEEDFS_MASTER:-seaweedfs:9333}"
TIMEOUT_SECONDS=82800 # 23 h, so a run never overlaps the next day's

cat > /usr/local/bin/seaweedfs-vacuum <<EOF
#!/bin/sh
echo "\$(date) seaweedfs-vacuum started (threshold ${THRESHOLD})"
# weed shell waits forever for an unreachable master and exits 0 on SIGTERM, hence SIGKILL; a real compaction of
# many volumes can take hours.
# It also exits 0 when a command fails, so look for an error in its output.
if ! output=\$(echo "lock; volume.vacuum -garbageThreshold=${THRESHOLD}; unlock" | timeout -s KILL ${TIMEOUT_SECONDS} weed shell -master=${MASTER} 2>&1); then
  echo "\$(date) seaweedfs-vacuum FAILED: weed shell did not finish within ${TIMEOUT_SECONDS} s"
elif echo "\$output" | grep -qi "error"; then
  echo "\$(date) seaweedfs-vacuum FAILED:"
  echo "\$output" | grep -i "error"
else
  echo "\$(date) seaweedfs-vacuum ok"
fi
EOF
chmod +x /usr/local/bin/seaweedfs-vacuum

# crond runs as PID 1, so its jobs reach the container log through /proc/1/fd/1.
echo "${SCHEDULE} /usr/local/bin/seaweedfs-vacuum > /proc/1/fd/1 2>&1" | crontab -
echo "seaweedfs-vacuum: '${SCHEDULE}' (TZ=${TZ:-UTC}), garbage threshold ${THRESHOLD}, master ${MASTER}"
exec crond -f -l 8
