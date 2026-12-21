# Cron Jobs

Cron jobs are recurring tasks used for database cleanup, synchronization, and system maintenance.

Most jobs run on the Queue Consumer service, which can have several replicas. Its recurring jobs are BullMQ job
schedulers in the `maintenance` queue (`queueConsumer/src/maintenance/maintenance.processor.ts`): every replica adds
missing or changed schedulers when it starts, and each run is a job that one replica takes. A lock per task in Redis
keeps one run of a task in progress at a time, so a run that is due while the previous one is still going is skipped.
The replica renews the lock while the task runs; when the replica dies, the lock expires after a minute and the task
runs again at its next scheduled time. The times are in the time zone of the queue consumer process.

Jobs that check the state of their own replica (Worker Healthcheck, Container Cleanup) and the jobs on the Backend use
`@Cron` from `@nestjs/schedule` and run on every instance. A recurring job that must run once per deployment gets an
entry in `ScheduledJob` (`packages/backend-common/src/queues/contracts.ts`) and in the `MaintenanceProcessor`.

## Jobs Inventory

| When         | Name                      | Location                | Description                                                                                                                                                                                                                                                               |
| ------------ | ------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Daily 1AM    | Failed Uploads            | Queue Consumer          | If a file is in the state Uploading for more than 12h, it, and its corresponding Queue Entry is considered Failed. Copies are left to Lost Copies. See [Multipart Upload Lifecycles](#multipart-upload-lifecycles).                                                       |
| Daily 2AM    | Storage Reconciliation    | Queue Consumer          | Compares S3 with the database: rewrites object tags that drifted, marks files without an object as Lost and counts objects without a file. See [Infrastructure](../application-structure/infrastructure.md).                                                              |
| Daily 3AM    | Fix File Hashes           | Queue Consumer          | Calculate File Hash for every file that doesn't have one.                                                                                                                                                                                                                 |
| Daily 3AM    | Delete Ended Sessions     | Backend                 | Deletes login sessions that ended (revoked, expired or idle) more than 30 days ago.                                                                                                                                                                                       |
| Daily 1AM    | Abandoned Versions        | Queue Consumer          | Part of Failed Uploads. Cancels new versions that are uploading for more than 24h and gives up on confirmed ones that were not read within 24h.                                                                                                                           |
| Daily 4AM    | Clean Up Uploads          | Backend                 | Deletes the objects of upload attempts that nobody can write to anymore.                                                                                                                                                                                                  |
| Daily 5AM    | Version Retention         | Queue Consumer          | Deletes versions that are not current for 30 days unless they are kept forever, and removes the stored objects of everything deleted long enough ago. See [Version Retention](#version-retention).                                                                        |
| Every 4h     | Check Group Access        | Queue Consumer          | Soft-deletes any GroupMembership where the expirationDate has passed.                                                                                                                                                                                                     |
| Hourly       | Recording Times Backfill  | Queue Consumer          | Queues up to 1,000 recordings and TUM trajectories without a recording start for a read of their index (TUM: first and last pose).                                                                                                                                        |
| Hourly       | Topic Stats Backfill      | Queue Consumer          | Off unless `TOPIC_STATS_BACKFILL=true`. Queues up to 1,000 files whose `topicStatsVersion` is below `TOPIC_STATS_VERSION` to compute per-topic first/last seen, chunk count, coverage and frequency. See [Topic Stats Backfill](#topic-stats-backfill).                   |
| Hourly       | Attachment Index Backfill | Queue Consumer          | Off unless `ATTACHMENT_INDEX_BACKFILL=true`. Queues up to 1,000 MCAP files whose `attachmentIndexVersion` is below `ATTACHMENT_INDEX_VERSION` and that failed fewer than 3 times to index their attachments. See [Attachment Index Backfill](#attachment-index-backfill). |
| Every 10 Min | Lost Copies               | Queue Consumer          | Queues file copies again whose job was lost. See [Lost Copies](#lost-copies).                                                                                                                                                                                             |
| Every Min    | Worker Healthcheck        | Queue Consumer          | Every Queue Consumer reports that it is alive and thus can process Jobs.                                                                                                                                                                                                  |
| Every Min    | Time Triggers             | Backend                 | Queues a check of the cron expressions of all time schedule triggers; the Queue Consumer starts the due actions.                                                                                                                                                          |
| Every 30s    | Container Cleanup         | Queue Consumer          | Check if containers have crashed or should be killed. Updates the DB                                                                                                                                                                                                      |
| Every 30s    | API Health Check          | Backend, Queue Consumer | Check which Queue Consumer have checked in within the last 2min. All others are set to unreachable and no longer receive Jobs. Their jobs are rescheduled.                                                                                                                |
| Every 10s    | Loki Health               | Backend, Queue Consumer | Probes Loki. Launching an action is refused while Loki is not ready, because its logs would be lost.                                                                                                                                                                      |
| Every 1s     | Queue Metrics             | Backend, Queue Consumer | Updates the Prometheus metrics of the file and action queues.                                                                                                                                                                                                             |

The jobs in `packages/backend-common` (API Health Check, Loki Health, Queue Metrics of the action queues) run in every
service that loads their module.

### Lost Copies

A copy (`POST /files/copy`) is `UPLOADING` until the queue consumer copied its data. Its job can get lost: the API died
before it queued it, or Redis lost its data. The job looks for pending copies (`UPLOADING` with a
`copySourceVersionUuid`) that were accepted more than 10 minutes ago and have no waiting, running or delayed job in the
`file-copies` queue, and queues them again. The job id is made from the copy, so a copy never has two jobs. A job that
failed without recording the result is removed first, because BullMQ keeps it and ignores a new job with the same id.

A copy is queued again at most 3 times (`copyRequeues`), then it is marked as `ERROR`. The `Failed Uploads` job leaves
these copies alone, a large batch can be queued for longer than 12h. Only copies that were accepted before the column
existed are handled there: it skips them while they have a pending job and marks them as failed otherwise.

### Multipart Upload Lifecycles

Note that the `Failed Uploads` job only marks the database entries as failed. The actual file chunks (incomplete
multipart uploads) residing in S3 are automatically aborted and deleted after 1 day via S3 bucket lifecycle rules that
are applied on application startup. The same rule removes the parts of a large copy whose queue consumer died.

### Version Retention

Deleting a file or a version never removes its stored object. It sets `purgeAfter` on the version, and the nightly job
removes the object after that: 30 days later for what a user deleted, at once for versions whose retention is over. The
job locks the file and looks at the version again before each removal, and never touches the current version of a file
that still exists, or data that a pending copy needs. Until the object is removed, a file can be brought back by resetting `deletedAt` and `purgeAfter`.

### Topic Stats Backfill

Every topic stores where in its file it has data: `firstSeen`, `lastSeen`, `chunkCount`, `coverage` (spans in
milliseconds since the recording start) and a `frequency` over its own span rather than the whole recording (null for a topic without a rate: a single message, a zero span, or, in a file of at least 5 chunks, a one-shot topic seen in fewer than 5). Ingestion
writes these for new files. The backfill computes them for older files from the file's own index, without reading any
message:

- MCAP: the chunk indexes in the summary section, read with range requests.
- ROS 1 bag: the chunk info records in the index at the end of the file, read with range requests.
- db3: nothing to read; the file only gets the version.
- `.log`: a log without topics was uploaded before logs were indexed, so the backfill downloads and reads it in full
  (as ingestion does) and stores its log types or levels as topics, with the recording time. A log that has topics
  only gets the version.

A file gets the current version whether or not its index could be read, so it is never retried. Raising
`TOPIC_STATS_VERSION` (in `packages/backend-common/src/services/topic-stats-backfill.ts`) makes the backfill recompute
every file. The job writes only its own columns and leaves `updatedAt` alone, so running it twice on a file is
harmless.

The cron is off by default. Enable it per deployment with `TOPIC_STATS_BACKFILL=true` in the environment of every
queue consumer: the replica that takes a run decides by its own setting.

### Attachment Index Backfill

Ingestion stores the attachments of every MCAP in `mcap_attachment`, one row per attachment of a file version, with
the offsets of its record and its data in the stored file. The backfill indexes MCAP files uploaded before that. It
reads only the footer and the summary section of each file with range requests, never the messages.

A file without an attachment index in its summary gets no rows. When the statistics record counts more attachments
than the index lists, the difference goes into `unindexedAttachmentCount`, and the attachments tab says how many are
missing. A file gets the current version only once its summary was read. A failed read (a storage timeout, a file that
is not a valid MCAP) adds one to `attachmentIndexFailures` instead, and the next runs pick the file up again, after the
files that failed less often. After `MAX_ATTACHMENT_INDEX_FAILURES` (3) failed reads the backfill stops selecting the
file. Raising `ATTACHMENT_INDEX_VERSION` (in `packages/backend-common/src/services/attachment-index-backfill.ts`) makes
the backfill read every MCAP again; reset `attachmentIndexFailures` in the same migration. The job writes only its own rows and columns and leaves `updatedAt` alone.

Until a file is indexed, the frontend and the CLI read its attachments from the recording's summary themselves.

The cron is off by default. Enable it per deployment with `ATTACHMENT_INDEX_BACKFILL=true` in the environment of every
queue consumer: the replica that takes a run decides by its own setting.
