# Queue Processor

The Queue Processor (`queueConsumer/`) is a NodeJS application. It reads jobs from the Redis queues and processes them.
The jobs are scheduled by the API. It is implemented in TypeScript with NestJS and TypeORM, and uses the `bull` library
through `@nestjs/bull` for queuing. The documentation can be found [here](https://docs.nestjs.com/techniques/queues).

As it connects directly to the Postgres database it needs to use the same schema. Thus the entities, enums and
environment variables are shared with the API in the `packages/backend-common` workspace package.

## Structure

| Directory               | Queue                     | Description                                                                                                                                                                                                            |
| ----------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/file-processor`    | `file-queue`              | Ingests uploaded files (S3 or Google Drive), extracts their metadata and converts ROS 1 bags to MCAP. Fills in missing recording times and topic statistics of older files.                                            |
| `src/file-copy`         | `file-copy`               | Copies the data of files inside the storage (`POST /files/copy`), 4 at a time per queue consumer.                                                                                                                      |
| `src/actions`           | `action-queue-<hostname>` | Runs actions in Docker containers: pulling images, starting and watching containers, logs and artifacts.                                                                                                               |
| `src/trigger-processor` | `trigger-queue`           | Starts actions for file and time schedule triggers.                                                                                                                                                                    |
| `src/fileCleanup`       | `file-cleanup`            | Marks stalled uploads as failed, repairs missing file hashes and compares the storage with the database every night.                                                                                                   |
| `src/accessGroupExpiry` | -                         | Removes expired access group memberships.                                                                                                                                                                              |
| `src/artifactUpload`    | -                         | The Python uploader. It runs in its own container after an action and uploads the `/out` folder as an artifact, with temporary storage credentials that can only write that action's archive (`<action uuid>.tar.gz`). |

### File Copies

The API creates the copies as `UPLOADING` in one transaction, queues one job per copy and answers `202` with their ids.
A copy that could not be queued is marked as `ERROR`, and one whose job was lost is queued again (see
[Lost Copies](../cron/CronJobs.md#lost-copies)). A job is tried 3 times and can also run more than once because its
queue consumer died:

- The update from `UPLOADING` to `OK` is conditional and writes the audit event in the same transaction, so a copy is
  finished once.
- The upload trigger is added to the `trigger-queue` after that, with a job id made from the copy. If the queue consumer
  dies in between, the next run of the job adds it; adding it twice has no effect.
- Storage tags are best effort, the nightly storage reconciliation repairs them.
- The copied version is the one that was current when the copy was accepted, also if a newer one is uploaded meanwhile.
- Objects are never removed by the job. Deleting a file, also an original or a copy in progress, leaves its object in the
  storage until [Version Retention](../cron/CronJobs.md#version-retention) removes it.
- `copySourceVersionUuid` of a pending copy names the version it is made from. It is cleared by the update that ends the
  copy. Version Retention does not remove an object that an `UPLOADING` copy names.

### Tracing

Each job runs in a span of its own, the root of the job's trace, named after the queue and the job
(`process file-queue processS3File`). A new `@Process` handler needs the `@TraceJob()` decorator from `src/tracing.ts`
next to it; without it, the job's SQL statements, Redis commands and S3 calls are not traced. See
[Tempo](./infrastructure.md#tempo).

### Action Queues

Every queue consumer has its own action queue, named after its hostname, so the API can send an action to a worker with
the right hardware. The recurring jobs are listed in [Cron Jobs](../cron/CronJobs.md).
