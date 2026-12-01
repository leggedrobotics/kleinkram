# Queue Processor

The Queue Processor (`queueConsumer/`) is a NodeJS application. It reads jobs from the Redis queues and processes them.
The jobs are scheduled by the API. It is implemented in TypeScript with NestJS and TypeORM, and uses the `bull` library
through `@nestjs/bull` for queuing. The documentation can be found [here](https://docs.nestjs.com/techniques/queues).

As it connects directly to the Postgres database it needs to use the same schema. Thus the entities, enums and
environment variables are shared with the API in the `packages/backend-common` workspace package.

## Structure

| Directory               | Queue                     | Description                                                                                                                                                                 |
| ----------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/file-processor`    | `file-queue`              | Ingests uploaded files (S3 or Google Drive), extracts their metadata and converts ROS 1 bags to MCAP. Fills in missing recording times and topic statistics of older files. |
| `src/file-copy`         | `file-copy`               | Copies the data of files inside the storage (`POST /files/copy`), 4 at a time per queue consumer.                                                                           |
| `src/actions`           | `action-queue-<hostname>` | Runs actions in Docker containers: pulling images, starting and watching containers, logs and artifacts.                                                                    |
| `src/trigger-processor` | `trigger-queue`           | Starts actions for file and time schedule triggers.                                                                                                                         |
| `src/fileCleanup`       | `file-cleanup`            | Marks stalled uploads as failed, repairs missing file hashes and compares the storage with the database every night.                                                        |
| `src/accessGroupExpiry` | -                         | Removes expired access group memberships.                                                                                                                                   |
| `src/artifactUpload`    | -                         | The Python uploader. It runs in its own container after an action and uploads the `/out` folder as an artifact.                                                             |

### File Copies

The API creates the copies as `UPLOADING` in one transaction, queues one job per copy and answers `202` with their ids.
A copy that could not be queued is marked as `ERROR`, and one whose job was lost is queued again (see
[Lost Copies](../cron/CronJobs.md#lost-copies)). A job is tried 3 times and can also run more than once because its
queue consumer died:

- The update from `UPLOADING` to `OK` is conditional and writes the audit event in the same transaction, so a copy is
  finished once.
- The upload trigger is added to the `trigger-queue` after that, with a job id made from the copy. If the queue consumer
  dies in between, the next run of the job adds it; adding it twice has no effect.
- `copySourceUuid` of a pending copy names its source. It is set when the copy is accepted and cleared by the update
  that ends the copy (`OK`, `ERROR` or deleted). Deleting a file is refused with `409` while an `UPLOADING` copy names
  it. Deleting locks the files and accepting a copy locks its sources, both in the order of their ids, and each checks
  again after it got the locks. No lock is held while data is copied.
- Storage tags are best effort, the nightly storage reconciliation repairs them.
- The new object is only deleted if its file is deleted. Deleting a file locks its row before it deletes the object, so
  a copy that finishes at the same time leaves no object behind.

### Action Queues

Every queue consumer has its own action queue, named after its hostname, so the API can send an action to a worker with
the right hardware. The recurring jobs are listed in [Cron Jobs](../cron/CronJobs.md).
