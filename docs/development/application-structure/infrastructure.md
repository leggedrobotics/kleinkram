# Infrastructure Services

The application relies on several infrastructure services running alongside the core application containers. These services handle storage, caching, monitoring, logging, and documentation.

## Storage & Caching

### SeaweedFS (Object Storage)

SeaweedFS is a high-performance distributed storage system for blobs, objects, files, and data lake, compatible with the Amazon S3 API. It is used to store unstructured data such as mission files (`.bag`, `.mcap`) and artifacts.

**Key Buckets:**

- `data`: Stores all mission files.
    - Files are named using their UUID (matching the database entry).
    - Metadata (filename, missionUuid, projectUuid) is stored as object tags. The tags are a copy of the database,
      which stays the source of truth. They are written after a change is saved and a failure doesn't undo the
      change, so they can drift. Every night at 2:00 the queue consumer compares the bucket with the database:
      it rewrites tags that drifted, marks files whose object is missing as _Lost_ (unless implausibly many look
      lost, which points at the storage instead) and counts objects without a database entry without deleting them.
      Look for `Storage reconciliation` in the queue consumer logs. Admins can also rewrite all tags from the admin
      settings.
- `artifacts`: Stores Kleinkram action artifacts.
    - Files are named using the action UUID.
- `dbdumps`: Stores PostgreSQL database dumps written by the deployment's backup job (see [Database Backups](#database-backups)).
    - Kleinkram itself never writes to this bucket.

The API server should never download or upload files directly to avoid performance bottlenecks. Instead, it issues presigned URLs or temporary credentials for clients to interact with SeaweedFS directly.

**Development Access:**
Dashboard: `http://localhost:9333`
S3 API: `http://localhost:9000`

Default Credentials: `seaweed` / `seaweed` (configured via environment)

::: warning Production Deployment
The [self-hosting](../self-hosting.md) setup runs SeaweedFS with a single `server` command that includes all components (master, volume, filer, and S3 gateway) in one process. This setup is convenient for development but may have scalability and reliability implications for production.

In production deployments, you should typically run these components separately instead of using our default configuration. This provides better fault isolation and horizontal scaling. For more information, please see the [official SeaweedFS Components Documentation](https://github.com/seaweedfs/seaweedfs/wiki/Components).
:::

### Storage Capacity

The storage figures on the System page, and the check that refuses an upload larger than the free space (HTTP 507),
come from SeaweedFS itself: the API asks the filer for its statistics over gRPC (`Statistics`, on the filer's HTTP port
plus 10000, `seaweedfs:18888` by default; see `S3_FILER_ENDPOINT`). SeaweedFS computes them from its own settings:

- **Used** is the size of this SeaweedFS's volumes, so other data on the same disk does not count.
- **Capacity** is the smaller of two limits: the volume slots (`-volume.max` × `-master.volumeSizeLimitMB`) and the
  used space plus the free space on the disk, less what `-volume.minFreeSpace` keeps free. If volumes written under a
  larger size limit hold more than that, the capacity reads as full.

The upload check is advisory, since SeaweedFS refuses writes itself once its disk is full. When the API cannot read the
statistics, or SeaweedFS reports a capacity of 0 bytes, it lets the upload through, logs a warning and counts it in
`backend_storage_check_skipped_total`. The API refreshes the figures every 20 s and uses the last ones for up to 5
minutes while SeaweedFS cannot be reached. Without usable figures, it asks the filer at most every 30 s, so uploads do
not each wait for an unreachable filer.

The shipped entrypoint runs SeaweedFS with `-volume.max=0`, where SeaweedFS derives the number of volume slots from the
free disk space, so the disk limits the capacity. SeaweedFS grants a new slot only for free space that the unfilled part
of every writable volume leaves over. The entrypoint therefore creates two volumes at a time
(`SEAWEEDFS_VOLUME_GROWTH_COUNT`), and a new instance uses volumes of 1 GiB, so that every bucket gets a volume on a disk
of a few GB.

Volumes keep the size they were written under, and under a smaller limit SeaweedFS counts each of them as one full slot,
so the capacity would read too low. The entrypoint therefore records the volume size limit in
`/data/.kleinkram-volume-size-limit` and keeps it across restarts:

1. `SEAWEEDFS_VOLUME_SIZE_LIMIT_MB`, when set, wins and is recorded.
2. Otherwise the recorded limit applies.
3. Otherwise, if `/data` already holds volumes, they were written under SeaweedFS's default of 30000 MiB, and that is
   recorded.
4. Otherwise (a new instance) 1024 MiB is recorded.

To move an existing instance to smaller volumes, set `SEAWEEDFS_VOLUME_SIZE_LIMIT_MB`. The existing volumes stay readable
and take no further writes. Until the free disk space exceeds what they hold beyond their new slot size, the capacity
reads too low and uploads are refused with HTTP 507.

To give an instance a fixed share of a disk it shares with other data, run SeaweedFS with a fixed `-volume.max` and a
volume size limit that fit that share. The API reads both from SeaweedFS and needs no setting of its own.

### Reclaiming Deleted Space (Vacuum)

Deleting an object in SeaweedFS only marks it as deleted; its bytes stay in the volume file until SeaweedFS compacts
("vacuums") that volume. Compaction copies the live data of the volume into a new file and swaps it in at the end, so
an interrupted compaction leaves the old file in place. While a volume is compacted it keeps serving reads, new uploads
go to other volumes, and only the final swap pauses it for a moment. It needs free space for the live data of one
volume (at most the 30 GiB volume size) on the same disk.

Compaction also costs disk I/O, and `docker/seaweedfs-entrypoint.sh` caps it at `SEAWEEDFS_COMPACTION_MBPS` (default
`50` MB/s). Without a cap, a compaction on a slow or network disk can keep the disk so busy that the volume server
misses its heartbeats (`no heartbeat for 15s` in the SeaweedFS log). The master then drops the volume server, and every
volume is unavailable until it re-registers, which on the RSL instance took 2 s. At 50 MB/s, compacting a volume with
25 GiB of live data takes about 9 minutes.

Compaction happens in two places:

- The SeaweedFS master compacts every volume above 30% deleted data, about every 15 minutes at any time of day
  (SeaweedFS's default).
- The `seaweedfs-vacuum` service of the [self-hosting](../self-hosting.md) setup runs `volume.vacuum` once a night, the way the SeaweedFS
  wiki schedules maintenance in Docker Swarm: a separate container with `crond` that calls `weed shell`. It compacts
  every volume above `SEAWEEDFS_VACUUM_GARBAGE_THRESHOLD` (default `0.15`), which the master never touches. A large
  store with many deletions otherwise keeps TiBs of deleted data in volumes between 15% and 30%. Each run logs
  `seaweedfs-vacuum ok` or `seaweedfs-vacuum FAILED: …`. Because `volume.vacuum` can stop early without an error (for
  example when the volume server re-registers during the run), the job lists the volumes afterwards and retries up to
  `SEAWEEDFS_VACUUM_MAX_ATTEMPTS` times (default `5`, sharing the 23-hour total timeout) before reporting
  `FAILED: N volumes still above threshold after M attempts`.

**Monitoring.** The job also pushes its `started`, `ok` and `FAILED` lines to Loki (`{job="seaweedfs-vacuum"}`, with
`level` `info` or `error`), so a dashboard can show them and alert on a night without `ok`. Alert on the missing `ok`
line, not on an error line: a job that stopped running logs nothing. The SeaweedFS metrics (`-metricsPort=9324`) cover
the rest:

| Metric                                                         | Shows                                                                                                         |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `SeaweedFS_volumeServer_total_disk_size{type="deleted_bytes"}` | Deleted data that is not compacted yet                                                                        |
| `SeaweedFS_master_admin_lock`                                  | `1` while a `weed shell` holds the cluster lock, e.g. the job                                                 |
| `SeaweedFS_volumeServer_vacuuming_commit_count{success}`       | Compacted volumes (counter)                                                                                   |
| `SeaweedFS_volumeServer_vacuuming_seconds`                     | Time per compaction (histogram)                                                                               |
| `SeaweedFS_volumeServer_master_disconnections`                 | Lost connections to the master; an increase outside a restart means every volume was unavailable for a moment |

A lower threshold frees more space but rewrites more: at threshold `t`, every byte freed costs `(1 - t) / t` bytes of
rewritten live data (2.3 at `0.3`, 5.7 at `0.15`, 9 at `0.1`).

::: warning The first run can be long
`volume.vacuum` compacts one volume after the other until all are below the threshold; it does not stop in the morning.
On a store that has never been compacted below 30%, the first run can take many hours (at 50 MB/s about 6 hours per
TiB of live data in the volumes to compact). The job stops a run after 23 hours. Check how much is waiting with
`volume.list` (it shows `Size` and `DeletedByteCount` per volume), and step the threshold down over a few nights
(for example `0.25`, `0.2`, then `0.15`).
:::

To compact by hand, run in the SeaweedFS container (it blocks until done, and fails instead of waiting while another
vacuum is running):

```bash
echo "lock; volume.vacuum -garbageThreshold=0.15; unlock" | weed shell -master=127.0.0.1:9333
```

### S3 Access Log

SeaweedFS can write one record per S3 request (its "audit log") and send it over the Fluent forward protocol. Kleinkram
does not read these records; they are for operators who want to see the requests that reach the storage, for example
to find out who fetched an object or to investigate unusual traffic. Download links record each use in the file's
audit log; the S3 access log adds the storage's side of every request, including uploads, previews and requests with
URLs handed out before.

It is off by default. To send the records to the stack's Loki, add a Fluent Bit container and point SeaweedFS at it
with `SEAWEEDFS_AUDIT_LOG_CONFIG`, in a `docker-compose.override.yml` next to the self-hosting compose file:

```yaml
services:
    seaweedfs:
        environment:
            SEAWEEDFS_AUDIT_LOG_CONFIG: /etc/seaweedfs-audit/audit.json
        volumes:
            - ./seaweedfs-audit.json:/etc/seaweedfs-audit/audit.json:ro
    fluent-bit:
        image: fluent/fluent-bit:3.2.10
        restart: unless-stopped
        command:
            [
                '/fluent-bit/bin/fluent-bit',
                '-c',
                '/fluent-bit/etc/kleinkram.yaml',
            ]
        volumes:
            - ./fluent-bit.yaml:/fluent-bit/etc/kleinkram.yaml:ro
        networks:
            - private
```

`seaweedfs-audit.json`; `timeout` is in nanoseconds, a string such as `"3s"` makes SeaweedFS fail to start:

```json
{ "fluent_host": "fluent-bit", "fluent_port": 24224, "timeout": 3000000000 }
```

`fluent-bit.yaml`:

```yaml
pipeline:
    inputs:
        - name: forward
          listen: 0.0.0.0
          port: 24224
    outputs:
        - name: loki
          match: '*'
          host: loki
          port: 3100
          labels: job=seaweedfs-audit
          line_format: json
```

Each record is a JSON line with `operation` (`REST.GET.OBJECT`, `REST.PUT.PART`, …), `bucket`, `key`, `status`,
`error_code`, `requester`, `requester_arn`, `access_key_id`, `remote_ip`, `user_agent`, `request_id` and `time`. A
client uploads to the uuid of the upload, and confirming the upload moves the object to the uuid of the file version.
The requests for a version after its upload are:

```txt
{job="seaweedfs-audit"} | json | key="<version uuid>"
| line_format "{{.operation}} {{.status}} {{.remote_ip}} {{.user_agent}}"
```

For the upload itself, filter by `key="<upload uuid>"`. The `upload` table links an upload to its version for one day:
the cleanup at 04:00 deletes the rows of uploads older than 24 hours, confirmed or not.

What the records can and cannot tell:

- **Who.** Downloads use URLs that the API signs with its own key, so `requester` is the backend's identity for every
  download; match the time and the key with the file's audit log to find the user. Uploads use a temporary key per
  upload, and `requester_arn` ends in `UploadSession-<random uuid>`, a new one for each set of upload credentials.
- **Complete or not.** A record has neither the number of bytes sent nor the duration, and a download that the client
  aborts is logged with status `200`. A ranged read (`206`) does not say which range.
- **Client address.** `remote_ip` is the first entry of `X-Forwarded-For` if the request has one, which the client can
  set. Behind a reverse proxy that appends to an existing header, the value is not trustworthy.
- **Delivery.** SeaweedFS sends the records asynchronously. While Fluent Bit is down or unreachable, records are
  dropped without an error in the SeaweedFS log.

Each request costs SeaweedFS about 0.5 ms more. A record is about 540 bytes before Loki compresses it. The CLI
downloads large files in 8 MiB parts, so it writes about 128 records per GB, while a browser download is one record.
Keep the records as long as the Loki retention (`observability/loki/loki-config.yml`) allows, or set a shorter
retention for `{job="seaweedfs-audit"}`.

### Database Backups

Kleinkram does not back up its own database. The production images are distroless and contain neither a shell nor
`pg_dump`, so backups are the job of the deployment, not of the API server.

The compose files in this repository contain no backup job. On your own instance, add one that
runs `pg_dump` with the same major version as the database server and uploads the result to the `dbdumps` bucket
(`S3_DB_BUCKET_NAME`). SeaweedFS deletes objects in that bucket after 30 days, a TTL that
`docker/seaweedfs-entrypoint.sh` sets when the container starts. Keep older copies by backing up the SeaweedFS data
directory or by copying the dumps somewhere else.

The backup job of the RSL instance, for example, runs two services next to the stack:

- `db-backup` (image `postgres:19`): every 6 h it writes `pg_dump -Fc` to a shared directory as
  `<database>_<UTC timestamp>.dump`, then checks that `pg_restore --list` can read the file.
- `db-backup-upload` (image `rclone/rclone`): moves finished dumps into the `dbdumps` bucket and deletes the local
  copy only after the upload succeeds.

Both log one line per run (`db-backup ok: …` or `db-backup FAILED: …`). Alert on a missing `ok` line, not on an error
line: a job that stopped running logs nothing.

**Restoring a dump:**

```bash
# download the dump, e.g. with the AWS CLI or rclone
aws --endpoint-url "$S3_ENDPOINT" s3 cp s3://dbdumps/grandtour_2026-11-11T060000Z.dump .

# restore into an empty database (here a throwaway container)
docker run -d --name restore-test -e POSTGRES_PASSWORD=test postgres:19
until docker exec restore-test pg_isready -U postgres -q; do sleep 1; done
docker cp grandtour_2026-11-11T060000Z.dump restore-test:/tmp/
docker exec restore-test createdb -U postgres grandtour
docker exec restore-test pg_restore -U postgres -d grandtour --no-owner /tmp/grandtour_2026-11-11T060000Z.dump

# check that the newest migration matches the deployed version
docker exec restore-test psql -U postgres -d grandtour -c 'select name from migrations order by id desc limit 1'
```

### Redis (Queue & Cache)

Redis is an in-memory key-value store used primarily for managing the job queues. Kleinkram needs Redis 6.2 or newer.

- **Queue Management**: The API adds jobs to the [BullMQ](https://docs.bullmq.io/) queues, whose keys start with
  `bullmq:`. The queues are listed in [Queue Processor](./queue-processor.md#structure).
- **Processing**: The Queue Processor service consumes the jobs. Its recurring jobs run through job schedulers in the
  `maintenance` queue, so each run happens on one replica (see [Cron Jobs](../cron/CronJobs.md)).
- **Logins**: started OAuth logins (`state`, PKCE verifier, for 10 minutes, see
  [How a Login is Bound to the Browser](../access-control/base-concepts.md#how-a-login-is-bound-to-the-browser)) and
  CLI device logins.

### Loki (Logging)

Loki is a log aggregation system. It collects logs from all actions and stores them in a time series database.

Because action logs are only readable through Loki, the API refuses to dispatch an action while Loki is unavailable;
such a run would execute with no retrievable logs. The rejection is a `503` with a `Retry-After` header, since it says
nothing about the submitted action itself.

Loki reports `/ready` as `503` for roughly 15 seconds after startup (ring join, WAL replay, `min_ready_duration`). The
compose files (`docker-compose.yml`, `docker-compose.testing.yml` and `self-hosting/docker-compose.yml`) therefore
gate `api-server` and `queue-consumer` on a one-shot `loki-ready` container rather than on `loki` itself, so a freshly
started stack never accepts submissions it is going to reject.

`LOKI_URL` points the services at Loki and defaults to `http://loki:3100`, the address inside the compose network. When
running the API on the host (`pnpm dev`), set `LOKI_URL=http://localhost:3100` in your `.env`.

## Monitoring & Observability

The platform uses a comprehensive stack for monitoring, logging, and tracing.

### Prometheus

Prometheus is a time-series database and monitoring toolkit. It scrapes metrics from the application services and infrastructure components to monitor health and performance.

`observability/prometheus/prometheus.yml` scrapes the API (`api-server:3000/metrics`), SeaweedFS (`seaweedfs:9324`, enabled
with `-metricsPort=9324` in the compose files), Tempo and the Postgres exporter. Tempo's metrics generator also writes
span metrics (`traces_spanmetrics_*`, request rate and latency per route) into Prometheus through remote write.

### Grafana

Grafana is the visualization platform used to display metrics, logs, and traces. It provides dashboards to visualize data collected by Prometheus, Loki, and Tempo.

### Loki

Grafana Loki is a log aggregation system. It collects logs from all containers, allowing for centralized log search and analysis within Grafana.

### Looking up a request ID

Users quote the request ID that the web UI and the CLI show with an error (the UI shows its first 8 characters, a click
copies all 32). The API server writes every log line of a request with that ID as `trace_id`, including one access log
line per request (see [Request IDs](./api-server.md#request-ids)). In Grafana's Explore view, select the Loki data
source and query:

```logql
{job="backend"} | json | trace_id = "4bf92f3577b34da6a3ce929d0e0e4736"
```

For the first 8 characters only, use `trace_id =~ "4bf92f35.*"`. When tracing is enabled, the same ID is the trace ID:
paste it into the Tempo data source (query type TraceQL or the trace ID search) to see the spans of the request. Tempo
keeps traces for a shorter time than Loki keeps logs, and with sampling only a share of them; the log lines are always
there. With `OTEL_SDK_DISABLED=true`, the ID is generated by the API and only Loki knows it.

### Tempo

Grafana Tempo is a distributed tracing backend. It stores traces to help visualize the flow of requests through the microservices, aiding in performance debugging.

The API server (`service.name` `backend`) and the queue consumer (`queue-consumer`) send their traces to Tempo over
OTLP/HTTP. Both start OpenTelemetry from `dist/instrumentation.js`, which Node loads with `--require` before the
application. Their webpack builds bundle only Kleinkram's own packages (`@kleinkram/*`) and leave everything from
`node_modules` external: the instrumentations patch a package when Node's `require` loads it, so a bundled `pg` or
`ioredis` would never be traced. The images ship `node_modules` for this.

Every span carries the resource attributes `service.name`, `service.namespace` (`kleinkram`), `service.version` (the
release) and, when the instance sets it, `deployment.environment.name` (see
[Environment Variables](../environment-variables.md#tracing)). Tempo's span metrics have a `service_version` label from
`service.version`.

A trace contains:

- **The root span**: the HTTP request in the API (`GET /files/:uuid`), or the BullMQ job in the queue consumer
  (`process files processS3File`). The `process` method of every worker carries the `@TraceJob()` decorator from
  `queueConsumer/src/tracing.ts`.
- **Spans for queue consumer methods** wrapped with `@tracing()` or `traceWrapper` from the same file.
- **One span per SQL statement** (`pg.query:SELECT …`), with the statement in `db.query.text`. Parameter values are not
  recorded: TypeORM sends them separately (`WHERE "uuid" = $1`), and the option that would record them
  (`enhancedDatabaseReporting`) is off. A query that builds values into its SQL text would show them, so pass values as
  parameters.
- **Redis commands**, with only the command and its keys (`serializeRedisCommand` in
  `packages/backend-common/src/tracing/redis-statement.ts`). The arguments are left out because BullMQ passes the job
  data to Redis as arguments.
- **S3 and STS calls** (`S3.HeadObject`, `STS.AssumeRole`) and other outgoing HTTP requests.
- **Queued jobs**: every `add` on a BullMQ queue inside a request or a job records a `send <queue>` span (kind
  `PRODUCER`), for example `send files` under the upload request.

A job is a trace of its own, not part of the request that queued it: it can wait in the queue and run for hours, and
every retry is a new trace. Its root span carries a span link to the `send <queue>` span instead, so Grafana's trace view
leads from the job to the request (or job) that queued it, and every retry links to the same span. The context travels
in the job options under `traceContext` (W3C `traceparent`, see `packages/backend-common/src/tracing/`). Jobs queued
outside a request, by a timer or at startup, have no link.

A job or wrapped method that throws records the exception on its span and sets the span status to `ERROR`, which
Tempo's span metrics count as `status_code="STATUS_CODE_ERROR"`. In the API, the HTTP instrumentation does the same for
responses with a 5xx status; 4xx responses stay unset.

Database, Redis and outgoing HTTP spans are only recorded inside a request or a job. Work outside of both (cron jobs in
the API, BullMQ's polling, sending logs to Loki, creating the buckets at startup) produces no spans or only a short trace
of its own. Spans for Nest controllers and guards are missing because `@opentelemetry/instrumentation-nestjs-core` does
not support NestJS 12 yet ([#2725](https://github.com/leggedrobotics/kleinkram/issues/2725)).

A request records about 5 to 50 spans, mostly one per SQL statement. All traces are kept by default. On a busy
instance, keep a share of them with `OTEL_TRACES_SAMPLER=parentbased_traceidratio` and `OTEL_TRACES_SAMPLER_ARG` (see
[Environment Variables](../environment-variables.md#tracing)); where no OTLP receiver runs, `OTEL_SDK_DISABLED=true`
turns tracing off. The sampler decides for a job on its own, because the job starts a trace of its own, so a kept job
can link to a request whose trace was dropped; the link's trace ID still finds the request's logs in Loki.

## Documentation

### Docs Service

The documentation (this site) is built using **VitePress** and runs as a standalone service container. It serves the static site generated from markdown files in the `docs` directory.
