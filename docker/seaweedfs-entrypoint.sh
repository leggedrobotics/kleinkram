#!/bin/sh
set -e

# 0. Validate required environment variables
if [ -z "$S3_ACCESS_KEY" ] || [ -z "$S3_SECRET_KEY" ]; then
  echo "ERROR: S3_ACCESS_KEY and S3_SECRET_KEY must be set"
  exit 1
fi

# 1. Create S3 Configuration
echo "Configuring SeaweedFS S3 API authentication..."
mkdir -p /etc/seaweedfs
cat <<EOF > /etc/seaweedfs/s3.json
{
  "roles": [
    {
      "name": "S3Access",
      "policies": [
        "UploadPolicy"
      ]
    }
  ],
  "policies": [
    {
      "name": "UploadPolicy",
      "document": "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":[\"s3:PutObject\",\"s3:AbortMultipartUpload\"],\"Resource\":[\"*\"]}]}"
    }
  ],
  "identities": [
    {
      "name": "kleinkram-backend",
      "credentials": [
        {
          "accessKey": "${S3_ACCESS_KEY}",
          "secretKey": "${S3_SECRET_KEY}"
        }
      ],
      "actions": [
        "Admin",
        "Read",
        "Write",
        "List",
        "Tagging",
        "sts:AssumeRole"
      ]
    }
  ]
}
EOF

# 2. Start SeaweedFS in the background
echo "Starting SeaweedFS server..."
mkdir -p /data
# Unthrottled compaction can keep the disk so busy that the volume server misses its heartbeats; the master then drops
# it and every volume is unavailable until it re-registers.
set -- -volume.compactionMBps="${SEAWEEDFS_COMPACTION_MBPS:-50}"
# With -volume.max=0 SeaweedFS grants a new volume only for free space that the unfilled part of every writable volume
# leaves over. Small volumes, and few of them per bucket, let all four buckets get one on a disk of a few GB.
# Volumes keep the size they were written under, and under a smaller limit SeaweedFS counts each of them as one full
# slot, which reports too little capacity. So an instance keeps its limit, recorded next to its volumes. Volumes without
# a record come from an instance that ran with SeaweedFS's default of 30000 MiB.
volume_size_limit_file=/data/.kleinkram-volume-size-limit
if [ -n "$SEAWEEDFS_VOLUME_SIZE_LIMIT_MB" ]; then
  volume_size_limit="$SEAWEEDFS_VOLUME_SIZE_LIMIT_MB"
elif [ -s "$volume_size_limit_file" ]; then
  volume_size_limit=$(cat "$volume_size_limit_file")
elif [ -n "$(find /data -maxdepth 1 -name '*.dat' | head -n 1)" ]; then
  volume_size_limit=30000
else
  volume_size_limit=1024
fi
# A full disk must not keep SeaweedFS from starting, so failing to record the limit only warns.
if [ "$(cat "$volume_size_limit_file" 2>/dev/null)" != "$volume_size_limit" ]; then
  if ! { echo "$volume_size_limit" > "$volume_size_limit_file.tmp" &&
    mv "$volume_size_limit_file.tmp" "$volume_size_limit_file"; } 2>/dev/null; then
    rm -f "$volume_size_limit_file.tmp"
    echo "WARNING: could not record the volume size limit in $volume_size_limit_file"
  fi
fi
echo "Volume size limit: ${volume_size_limit} MiB"
set -- "$@" -master.volumeSizeLimitMB="$volume_size_limit"
if [ -n "$SEAWEEDFS_AUDIT_LOG_CONFIG" ]; then
  set -- "$@" -s3.auditLogConfig="$SEAWEEDFS_AUDIT_LOG_CONFIG"
fi
export WEED_MASTER_VOLUME_GROWTH_COPY_1="${SEAWEEDFS_VOLUME_GROWTH_COUNT:-2}"
/usr/bin/weed server -dir=/data -s3 -s3.port=9000 -s3.config=/etc/seaweedfs/s3.json -ip.bind=0.0.0.0 -s3.ip.bind=0.0.0.0 -metricsPort=9324 -volume.max=0 "$@" &

# 3. Wait for the server to be actually ready (Healthcheck Loop)
echo "Waiting for SeaweedFS Master to startup..."
timeout=30
while ! curl -s http://127.0.0.1:9333/cluster/status > /dev/null; do
  if [ $timeout -le 0 ]; then echo "SeaweedFS Master failed to start"; exit 1; fi
  echo "SeaweedFS Master not ready yet, retrying..."
  sleep 1
  timeout=$((timeout - 1))
done

echo "Waiting for SeaweedFS S3 to startup..."
timeout=30
while ! curl -s http://127.0.0.1:9000/ > /dev/null; do
  if [ $timeout -le 0 ]; then echo "SeaweedFS S3 failed to start"; exit 1; fi
  echo "SeaweedFS S3 not ready yet, retrying..."
  sleep 1
  timeout=$((timeout - 1))
done

# 4. Create Buckets
echo "Creating buckets via Filer..."

create_bucket() {
  local bucket_name=$1
  echo "Creating bucket: ${bucket_name}"

  # Perform request, capture output and HTTP code
  local response
  response=$(curl -s -w "\n%{http_code}" -X POST "http://127.0.0.1:8888/buckets/${bucket_name}/")

  # Extract HTTP code (last line) and body
  local http_code=$(echo "$response" | tail -n1)
  local body=$(echo "$response" | sed '$d')

  if [ "$http_code" = "201" ] || [ "$http_code" = "200" ]; then
    echo "-> Bucket ${bucket_name} created successfully."
  elif [ "$http_code" = "409" ] || echo "$body" | grep -q 'already exists'; then
    echo "-> Bucket ${bucket_name} already exists."
  else
    echo "-> WARNING: Failed to create bucket ${bucket_name}. HTTP Status: ${http_code}. Response: $body"
  fi
}

# S3 Buckets are mounted as directories inside SeaweedFS's Filer under /buckets/
create_bucket "${S3_DATA_BUCKET_NAME:-data}"
create_bucket "${S3_DB_BUCKET_NAME:-dbdumps}"
create_bucket "${S3_ARTIFACTS_BUCKET_NAME:-action-artifacts}"
# No TTL is configured for the scripts bucket below: an action keeps a reference
# to the script it ran, so expiring the object would make old runs unreadable.
create_bucket "${S3_SCRIPTS_BUCKET_NAME:-action-scripts}"

echo "Configuring Bucket TTL..."
# Apply a 90-day TTL to the action-artifacts bucket so all objects inside inherit it
echo "fs.configure -locationPrefix=/buckets/${S3_ARTIFACTS_BUCKET_NAME:-action-artifacts}/ -ttl=90d -apply" | /usr/bin/weed shell -master=127.0.0.1:9333 || true
# Database dumps are written by a backup job of the deployment, not by Kleinkram;
# keep them for 30 days (see docs/development/application-structure/infrastructure.md)
echo "fs.configure -locationPrefix=/buckets/${S3_DB_BUCKET_NAME:-dbdumps}/ -ttl=30d -apply" | /usr/bin/weed shell -master=127.0.0.1:9333 || true

echo "SeaweedFS is ready!"

# 5. Keep the container running
wait
