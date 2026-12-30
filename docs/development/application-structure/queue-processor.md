# Queue Processor

The Queue Processor (`queueConsumer/`) is a NodeJS application. It reads jobs from the Redis queues and processes them.
The jobs are scheduled by the API. It is implemented in TypeScript with NestJS and TypeORM, and uses
[BullMQ](https://docs.bullmq.io/) through `@nestjs/bullmq` for queuing (see the
[NestJS documentation](https://docs.nestjs.com/techniques/queues)).

As it connects directly to the Postgres database it needs to use the same schema. Thus the entities, enums and
environment variables are shared with the API in the `packages/backend-common` workspace package.

## Structure

| Directory               | Queue                | Description                                                                                                                                                                                                            |
| ----------------------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/file-processor`    | `files`              | Ingests uploaded files (S3 or Google Drive), extracts their metadata and converts ROS 1 bags to MCAP. Fills in missing recording times and topic statistics of older files. Up to 9 jobs at a time per queue consumer. |
| `src/file-processor`    | `file-repair`        | Extracts the topics of ROS 1 bags again when an admin asks for it.                                                                                                                                                     |
| `src/file-copy`         | `file-copies`        | Copies the data of files inside the storage (`POST /files/copy`), 4 at a time per queue consumer.                                                                                                                      |
| `src/actions`           | `actions-<hostname>` | Runs actions in Docker containers: pulling images, starting and watching containers, logs and artifacts.                                                                                                               |
| `src/trigger-processor` | `triggers`           | Starts actions for file, completion and time schedule triggers.                                                                                                                                                        |
| `src/maintenance`       | `maintenance`        | Runs the recurring jobs of the queue consumer, see [Cron Jobs](../cron/CronJobs.md).                                                                                                                                   |
| `src/fileCleanup`       | -                    | Marks stalled uploads as failed, repairs missing file hashes and compares the storage with the database every night.                                                                                                   |
| `src/accessGroupExpiry` | -                    | Removes expired access group memberships.                                                                                                                                                                              |
| `src/artifactUpload`    | -                    | The Python uploader. It runs in its own container after an action and uploads the `/out` folder as an artifact, with temporary storage credentials that can only write that action's archive (`<action uuid>.tar.gz`). |

### Queue Contracts

`packages/backend-common/src/queues/contracts.ts` holds what the API and the queue consumer agree on: the queue names
(`QueueName`, `actionQueueName`), the job names of each queue and a map from job name to payload (`FileJobs`,
`TriggerJobs`, …). Add a job there first. `QueueJobs` ties each queue name to its job map, so the type of a queue follows
from its name: `createQueue(QueueName.FILES)` returns a queue of `FileJobs`. `enqueue(queue, name, data, options)` only
accepts the payload of that name, and a worker narrows `TypedJob<…>` to the payload with a `switch` on `job.name`. Every
queue uses the Redis key prefix `bullmq` (`QUEUE_PREFIX`).

The queue consumer registers every queue once, in `src/queues/queues.module.ts`; each registration opens a Redis
connection. A feature module imports `QueuesModule` and injects a queue by its token class, without a decorator:

```ts
constructor(private readonly fileQueue: FilesQueue) {}
```

The token classes (`FilesQueue`, `TriggersQueue`, …, and `OwnActionQueue` for the action queue of the queue consumer)
are typed as their queue, so the job map cannot differ from the queue's name. The API creates its queues with
`createQueue` and closes them in `onModuleDestroy`.

A job with a custom id (`jobId`) is added once: while a job with that id exists, in any state, adding another one has
no effect. A custom id must not be a number and must not contain `:`, so the ids in Kleinkram join their parts
with `-` (`processS3File-<uuid>`, `file-copy-<uuid>`). Every id is built in
`packages/backend-common/src/queues/job-ids.ts`.

### Job Retention

`enqueue` gives every job the retention of its queue from `JOB_RETENTION` in
`packages/backend-common/src/queues/job-options.ts`; options passed to `enqueue` take precedence. Finished jobs stay in
Redis to look into, then BullMQ removes them when a later job of the queue finishes:

| Queue            | Completed jobs      | Failed jobs                   |
| ---------------- | ------------------- | ----------------------------- |
| `files`          | 1 day, at most 1000 | 7 days, no limit on the count |
| `file-copies`    | removed at once     | 7 days, at most 1000          |
| `file-repair`    | 1 day, at most 1000 | 7 days, at most 1000          |
| `triggers`       | 1 day, at most 1000 | 7 days, at most 1000          |
| `actions-<host>` | removed at once     | 7 days, at most 1000          |
| `maintenance`    | the last 100        | the last 100                  |

The backfill jobs on `files` are removed as soon as they finish. A count limits the completed or failed jobs of the
whole queue, not only those of the job that sets it. `files` keeps failed jobs without a count, because a stopped
ingestion fails while its worker still runs: as long as its job exists, a confirm of that upload answers `409` instead
of queueing a second ingestion.

A job id only keeps a job from being added twice while the job is kept. Trigger jobs that must start their actions once
also carry a BullMQ deduplication id with a time to live, which outlives the job: the upload trigger of a copy and the
completion of an action for 1 day, the time trigger check of a minute for 10 minutes.

### File Copies

The API creates the copies as `UPLOADING` in one transaction, queues one job per copy and answers `202` with their ids.
A copy that could not be queued is marked as `ERROR`, and one whose job was lost is queued again (see
[Lost Copies](../cron/CronJobs.md#lost-copies)). A job is tried 3 times and can also run more than once because its
queue consumer died:

- The update from `UPLOADING` to `OK` is conditional and writes the audit event in the same transaction, so a copy is
  finished once.
- The upload trigger is added to the `triggers` queue after that, with a deduplication id made from the copy (see
  [Job Retention](#job-retention)). If the queue consumer dies in between, the next run of the job adds it; adding it
  twice within a day has no effect.
- Storage tags are best effort, the nightly storage reconciliation repairs them.
- The copied version is the one that was current when the copy was accepted, also if a newer one is uploaded meanwhile.
- Objects are never removed by the job. Deleting a file, also an original or a copy in progress, leaves its object in the
  storage until [Version Retention](../cron/CronJobs.md#version-retention) removes it.
- `copySourceVersionUuid` of a pending copy names the version it is made from. It is cleared by the update that ends the
  copy. Version Retention does not remove an object that an `UPLOADING` copy names.

### Tracing

Each job runs in a span of its own, the root of the job's trace, named after the queue and the job
(`process files processS3File`). The `process` method of a new worker needs the `@TraceJob()` decorator from
`src/tracing.ts`; without it, the job's SQL statements, Redis commands and S3 calls are not traced. See
[Tempo](./infrastructure.md#tempo).

### Action Queues

Every queue consumer has its own action queue, named after its hostname, so the API can send an action to a worker with
the right hardware. The recurring jobs are listed in [Cron Jobs](../cron/CronJobs.md).
