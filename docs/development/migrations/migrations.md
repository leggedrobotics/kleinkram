# Database Migration

We rely on TypeORM Migrations to manage database schema changes safely and efficiently. See [TypeORM Migrations](https://typeorm.io/migrations) for more information.

::: warning Working Directory
All commands on this page must be run from the `/backend/` directory. The `migration:*` scripts are defined in `backend/package.json`, not in the repository root, so `pnpm run migration:check` from the root fails with `Missing script`.

```bash
cd backend
```

:::

## Local Development (Auto-Sync)

Development environments (e.g., `docker compose up --build --watch`) run with `synchronize: true`.

- **Automatic Updates**: Schema changes in your entities are applied immediately on restart/hot-reload.
- **No Manual Migrations**: You do _not_ need to generate migration files for local iteration.

::: danger Synchronize can cause data loss
`synchronize: true` can cause data loss (e.g., dropping columns). Never use this in production.
:::

## Generating Migrations for Production

When your changes are ready for review or deployment, generate a migration file.

Also update the [database schema page](../application-structure/database-schema.md), which is generated from the
entities: run `pnpm --filter kleinkram-docs run gen:entities` from the repository root and commit the result.

### Recommended: Clean Generation

Generate migrations against a pristine state to prevent local database drift from polluting your migration history. This uses a temporary Docker container to compare your entities against the existing migrations.

```bash
# Usage: pnpm run migration:generate:clean <name>
pnpm run migration:generate:clean add-user-profile
```

### CI Enforcement

Robust pipelines require valid migrations. Our CI runs a check on every PR to `main` and `dev` that verifies:

1. All migrations are generated.
2. Current entities match the migration state.

**If CI fails:** You likely changed an entity but forgot to generate a migration. Run the clean generation command locally and commit the result. You can verify this locally before pushing (requires Docker, since the check spins up a temporary `postgres:17` container):

```bash
pnpm run migration:check
```

Note that some dependency upgrades change the schema TypeORM derives from unchanged entities (for example, TypeORM 1 changed the default `ON DELETE`/`ON UPDATE` behavior of many-to-many junction tables). In that case the check fails without any entity change; commit the generated migration under a descriptive name.

Read every generated migration before you commit it. An index that exists in the database but is not declared with
`@Index` on the entity shows up as a `DROP INDEX` in `up`. This is how `1767946605375-recreate-indexes.ts` dropped the
index on `file_entity."missionUuid"` (see below).

### Fallback: Standard Generation

If Docker is unavailable or you prefer to generate migrations based on your local database state, you can use the standard TypeORM CLI commands. _Use with caution._

```bash
pnpm run typeorm migration:generate migration/migrations/migration-name -d migration/dev/migration.config.ts
```

## Production & Staging

Apply migrations using the standard TypeORM CLI commands pointing to the environment-specific configuration.

### Configuration

To run local or manual migrations, you must set up your environment variables.

1. **Copy the example configuration:**

```bash
    cp migration/example.env migration/.env
```

2. **Configure credentials:**
   Edit `migration/.env` with your database connection details. The file is git-ignored. The dev configuration reads the `dev_*` variables, the production configuration the `prod_*` variables (`dbhost`, `port`, `dbname`, `dbuser`, `dbpassword`, `ssl`).

### Check Which Migrations Are Pending

Before applying anything, list the migrations known to the code and whether the target database has them (`[X]` applied, `[ ]` pending). This is read-only.

```bash
# Staging / Dev
pnpm run typeorm migration:show -d migration/dev/migration.config.ts

# Production
pnpm run typeorm migration:show -d migration/prod/migration.config.ts
```

### Apply Migrations

```bash
# Staging / Dev
pnpm run typeorm migration:run -d migration/dev/migration.config.ts

# Production
pnpm run typeorm migration:run -d migration/prod/migration.config.ts
```

### Revert Migrations

Undo the last applied migration if necessary.

```bash
# Staging / Dev
pnpm run typeorm migration:revert -d migration/dev/migration.config.ts

# Production
pnpm run typeorm migration:revert -d migration/prod/migration.config.ts
```

::: warning Enum migrations
Migrations that add a value to a Postgres enum (for example new `FileState` or `ActionState` values) can only be reverted while no row uses the new value; otherwise the `down()` cast fails. See [#2367](https://github.com/leggedrobotics/kleinkram/issues/2367).

A value added with `ALTER TYPE ... ADD VALUE` cannot be used before the transaction commits, and all pending migrations run in one transaction. If a migration also writes rows with the new value, recreate the enum instead (rename the old type, create the new one, cast the column, drop the old type), as `AddPublicAccessGroup1790176718482` and `AutoRecoverMcap1796300000000` do.
:::

## Notes on Individual Migrations

### Project-Scoped Metadata Types (`1796400000000`)

`1796400000000-project-scoped-metadata-types.ts` makes every metadata type belong to one project
([#853](https://github.com/leggedrobotics/kleinkram/issues/853),
[#1395](https://github.com/leggedrobotics/kleinkram/issues/1395)). It adds `metadata_type.projectUuid` (not null,
`ON DELETE CASCADE`) and `metadata_type.required`, and drops the join table `metadata_type_projects_project`.

- Each global type is split into one row per project that uses it, that is, has values for it or required it.
- The project with the most values keeps the original row and its UUID, so links and scripts that use the UUID keep
  working for the largest user. Every other project gets a copy with a new UUID, and its values are moved to the copy.
- `required` is taken from the old join table. Types that no project uses are deleted.
- Names are unique per project ignoring case (`IDX_metadata_type_project_lower_name` on
  `("projectUuid", lower(name))`). If two types whose names differ only in case end up in the same project, the one
  with fewer values there is renamed to `<name> (<datatype>, <first 8 characters of the UUID>)`, e.g.
  `Robot (string, 3f2a9c1b)`, instead of failing the deploy.
- `down` restores the global model and the join table, but keeps the copies: they can't be merged back without losing
  which value belonged to which copy.

The migration was tested (up, down and a case clash) on a local database with mock data. Deploy it together with the backend that
rejects clients older than 0.67.0.

### File Mission Index (`1796500000000`)

`1796500000000-add-file-mission-index.ts` restores `IDX_cff24fb6f37558b50778134d28` on `file_entity."missionUuid"`.
`1766151003272-add-indexes.ts` created it, but `1767946605375-recreate-indexes.ts` dropped it again together with
`IDX_6d71c0142267fbeaba6cae0e5d` on `mission."projectUuid"`. Despite its name and commit message ("add back missing
indexes"), that migration was generated from entities that did not declare these indexes, so its `up` drops them.
Without the index, the file count and size of every mission in the mission list scanned all of `file_entity`.
`FileEntity` now declares the index, so generated migrations keep it. The index on `mission."projectUuid"` comes back with `1796800000000` (see below).

Every Kleinkram instance that ran `1767946605375` lacks the index and gets it from this migration. It uses
`CREATE INDEX IF NOT EXISTS` only because the index was created by hand (`CONCURRENTLY`) on the RSL instance
(datasets.leggedrobotics.com) on 2026-12-03; there the migration changes nothing. The plain `CREATE INDEX` blocks writes
to `file_entity` while it builds (1.6 s for 28,000 files on the RSL instance).

### Mission Access Membership Expiry (`1796700000000`)

`1796700000000-fix-mission-access-membership-expiry.ts` recreates `mission_access_view_entity` so that it ignores group
memberships past their `expirationDate`, as `project_access_view_entity` does. Before, a user whose membership had
expired kept the rights the group was granted on single missions (`mission_access`) until the queue consumer's expiry
job deleted the membership.

The migration drops and recreates the view (`DROP VIEW IF EXISTS`), so it ends in the same state whether the view is
unfixed, fixed by hand, or missing. No data is copied, so its run time does not grow with the size of an instance. The
drop takes an `ACCESS EXCLUSIVE` lock on the view that is held until the migration transaction commits: it first waits
for running queries that read the view (every mission permission check and listing does), and new ones wait behind
it. Run it when no long listing query is running; on an idle instance the lock is held for milliseconds.

### Recent Projects and Permission Indexes (`1796800000000`)

`1796800000000-add-recent-projects-and-permission-indexes.ts` adds five indexes for the recent projects on the dashboard
(`GET /projects/recent`) and for the permission checks (`GET /users/me/permissions` and every lookup in
`project_access_view_entity`):

| Index                                    | Columns                                                       |
| ---------------------------------------- | ------------------------------------------------------------- |
| `IDX_file_entity_active_mission_updated` | `file_entity ("missionUuid", "updatedAt")`, files not deleted |
| `IDX_file_entity_active_updated`         | `file_entity ("updatedAt", "missionUuid")`, files not deleted |
| `IDX_6d71c0142267fbeaba6cae0e5d`         | `mission ("projectUuid")`                                     |
| `IDX_group_membership_user`              | `group_membership ("userUuid")`                               |
| `IDX_access_group_type`                  | `access_group ("type")`                                       |

`IDX_6d71c0142267fbeaba6cae0e5d` is the index on `mission."projectUuid"` that `1767946605375-recreate-indexes.ts`
dropped (see above), under its old name.

Each plain `CREATE INDEX` blocks writes to its table while it builds. On a copy of the RSL instance (28,000 files,
1,400 missions) each took less than 20 ms, and the two `file_entity` indexes are about 1 MB each. Because
`file_entity."updatedAt"` is now indexed, updates of a file row can no longer be HOT updates; every index on
`file_entity` is written on each update.

### Action Trigger Scope (`1796900000000`)

`1796900000000-action-trigger-one-scope.ts` adds `CHK_action_trigger_one_scope`
(`num_nonnulls("missionUuid", "projectUuid") = 1`): every row of `action_trigger` belongs to exactly one mission or one
project ([#2737](https://github.com/leggedrobotics/kleinkram/issues/2737)). Mission triggers are created through the API
with only `missionUuid`; the automatic MCAP recovery trigger of a project has only `projectUuid`. A row with neither has
no scope that dispatch or the access guards can resolve, and a row with both is ambiguous.

On the RSL instance every row already follows the rule. If an instance has rows that break it (soft-deleted rows
included), the migration changes nothing and fails with a message that lists each offending trigger UUID and which
columns are set. Set exactly one of the two columns on each of them, or delete them, then run the migrations again.

The migration locks `action_trigger` (`ACCESS EXCLUSIVE`) and scans it twice, once for the check and once to validate
the constraint. Reads and writes of triggers wait until the migration transaction commits; the table holds one row per
trigger, so this takes milliseconds even on a large instance. `down` drops the constraint.

### Partial Unique Access Constraints (`1797000000000`)

`1797000000000-partial-unique-access-constraints.ts` turns three unique constraints into unique indexes that ignore
soft-deleted rows (`WHERE "deletedAt" IS NULL`), as `unique_access_group_name` already does
([#2735](https://github.com/leggedrobotics/kleinkram/issues/2735)):

| Table              | Index                                     | Columns                              |
| ------------------ | ----------------------------------------- | ------------------------------------ |
| `group_membership` | `no_duplicated_user_in_access_group`      | `("accessGroupUuid", "userUuid")`    |
| `project_access`   | `no_duplicated_access_groups_per_project` | `("accessGroupUuid", "projectUuid")` |
| `mission_access`   | `no_duplicated_access_groups_per_mission` | `("accessGroupUuid", "missionUuid")` |

The backend checks for an existing membership or grant through TypeORM, which skips soft-deleted rows. With the full
constraint, a soft-deleted row passed that check and then made the insert fail, so the user or project could not be
added again. Soft-deleted rows are kept; the partial index ignores them.

`up` drops each name both as a constraint and as an index (`IF EXISTS`) and creates the partial index, so it ends in
the same state on every instance, including one where the index was already made partial by hand. Each index is
rebuilt under an `ACCESS EXCLUSIVE` lock on its table, which blocks permission checks until the migration transaction
commits. The three tables hold one row per membership or grant, so the rebuild takes milliseconds even on a large
instance.

`down` restores the full constraints. They would fail on a soft-deleted row that shares its key with another row, so
`down` hard-deletes those rows first, keeping the live row, or else the most recently deleted one.

::: warning Deploy the backend first
This migration breaks the project access upsert of older backends: their `ON CONFLICT ("projectUuid",
"accessGroupUuid")` names no index predicate, so Postgres finds no matching conflict target once the index is partial,
and `POST /projects/:uuid/access` fails with a 500. The backend that ships with this migration passes
`WHERE "deletedAt" IS NULL`, which matches both the old full constraint and the new partial index. Deploy that backend
first, then run the migration, unlike the usual order in the release checklist below.
:::

### Access Views Ignore Soft-Deleted Rows (`1797100000000`)

`1797100000000-access-views-ignore-soft-deleted.ts` recreates `project_access_view_entity` and
`mission_access_view_entity` so that they skip soft-deleted rows of `project_access`, `mission_access`,
`group_membership` and `access_group`. The views are raw SQL and get no soft-delete filter from TypeORM, so they counted
those rows: a soft-deleted membership still gave its group's rights, and since `1797000000000` a soft-deleted grant kept
its rights next to a lower grant added later, because the views take `MAX(rights)`. On an instance with soft-deleted
memberships or grants (the RSL instance has 3 soft-deleted memberships), the affected users lose those rights when the
migration runs.

Like `1796700000000`, it drops and recreates the views (`DROP VIEW IF EXISTS`), copies no data, and takes an
`ACCESS EXCLUSIVE` lock on each view until the migration transaction commits; on an idle instance that lasts
milliseconds. It works with the 0.68.0 backend.

### Access Group Deletion (`1797200000000`)

`1797200000000-group-grants-restrict-keep-audit-log.ts` settles what happens to the rows that point to an access group
when the group is deleted ([#2736](https://github.com/leggedrobotics/kleinkram/issues/2736)):

| Table                              | Before      | After                                  |
| ---------------------------------- | ----------- | -------------------------------------- |
| `project_access`, `mission_access` | `NO ACTION` | `RESTRICT`                             |
| `group_membership`                 | `CASCADE`   | `CASCADE` (unchanged)                  |
| `access_group_event`               | `CASCADE`   | no foreign key, new column `groupName` |

It also adds the event type `DELETE_GROUP`.

- `groupName` is backfilled from `access_group`, including soft-deleted groups. Events whose group no longer exists
  (possible only where the foreign key was dropped by hand) get the group's UUID as name. Events of groups deleted
  before this migration were removed by the old `CASCADE` and cannot be recovered.
- `groupName` stays nullable. A backend that does not know the column yet keeps writing events, without a name, when
  the migration runs before the new backend is deployed. The new backend always sets it.
- The old backend keeps working against the migrated schema: it deletes a group's grants before the group, as the
  `RESTRICT` constraints require.
- Every step uses `IF EXISTS`/`IF NOT EXISTS` or fixed constraint names, so it ends in the same state on an instance
  where a step was done by hand.
- `down` restores the old constraints. It has to delete the events of groups that no longer exist and all
  `DELETE_GROUP` events, since the cascading foreign key cannot point to them.

Cost: the backfill rewrites every row of `access_group_event` (about 0.5 s per 100,000 events on a laptop) and runs
first, while it locks only that table. Then the constraint changes take `ACCESS EXCLUSIVE` locks on
`project_access` and `mission_access`, held until the migration transaction commits. Adding the two
foreign keys scans both grant tables once. Permission checks wait for that time, which on most instances is well
below a second. The value added with `ALTER TYPE ... ADD VALUE` is not used before the transaction commits.

The `RESTRICT` check on a group delete looks up the group's grants, soft-deleted ones included, so it cannot use the
partial unique indexes from `1797000000000` and scans `project_access` and `mission_access`. Both hold one row per
grant, and groups are deleted rarely.

### Action Completed Trigger (`1797300000000`)

`1797300000000-action-completed-trigger.ts` adds the trigger type and action trigger source `ACTION_COMPLETED`
([#2074](https://github.com/leggedrobotics/kleinkram/issues/2074)), and two columns on `action`: `upstreamActionUuid`
(foreign key to `action`, `ON DELETE SET NULL`, with the partial index `IDX_action_upstream_action`) and
`pipelineDepth` (`integer`, default `0`).

- Adding the columns takes an `ACCESS EXCLUSIVE` lock on `action` until the migration commits. The foreign key and the
  index each scan `action` once under that lock, so no action can be read, submitted or change state during those two
  scans, which grow with the number of actions.
- Every step uses `IF NOT EXISTS` or a fixed constraint name.
- The old backend keeps working against the migrated schema.
- `down` deletes all `ACTION_COMPLETED` triggers and sets the trigger source of the actions they started to `MANUAL`,
  since Postgres cannot drop an enum value.

### Recording Dates (`1797400000000` to `1797700000000`)

Four migrations change how recording, upload and metadata dates are stored
([#849](https://github.com/leggedrobotics/kleinkram/issues/849)). Each one checks the current state first (`IF NOT EXISTS`,
or the type a column has), so it ends in the same state on an instance where a step was done by hand. Each one sets the
session time zone to UTC for its statements, because the `timestamp` columns hold UTC.

| Migration                                       | What it does                                                                                                                                                                                                                                                                     |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `1797400000000-clean-sim-time-and-add-duration` | Adds `file_version_entity."recordingDurationSeconds"`. Removes recording dates outside [2000, 2100) UTC (simulation time, clocks counting from boot); `date` falls back to the upload time. A version whose start and end both lie before 2000 keeps its length as the duration. |
| `1797500000000-add-mission-recording-range`     | Adds `mission."recordingStartDate"` and `"recordingEndDate"` and fills them from the current versions of the files that are not deleted or canceled. Adds `IDX_mission_project_recording_start` and `IDX_file_version_recording_start`.                                          |
| `1797600000000-metadata-date-column-to-date`    | Turns `metadata."DATE"` into `date`. Every client stored a date as midnight UTC, so the UTC date is the date that was entered.                                                                                                                                                   |
| `1797700000000-timestamps-to-timestamptz`       | Turns `createdAt`, `updatedAt` and `deletedAt` of every table, and the timestamps of `file_version_entity`, into `timestamptz`.                                                                                                                                                  |

Cost on a large instance:

- `1797400000000` scans `file_version_entity` once and updates only the versions with dates outside the window.
- `1797500000000` fills the range in chunks of 5,000 missions, each one statement over the files of those missions, and
  locks the updated `mission` rows until the migration transaction commits. The two indexes are built with a plain
  `CREATE INDEX`, which blocks writes to `mission` and `file_version_entity` while it builds: TypeORM runs all pending
  migrations in one transaction, which rules out `CONCURRENTLY`.
- `1797600000000` rewrites `metadata` under an `ACCESS EXCLUSIVE` lock. Reads of mission metadata, and with them the
  mission list, wait until the transaction commits; this is well below a second for 100,000 values.
- `1797700000000` takes an `ACCESS EXCLUSIVE` lock on every table until the transaction commits. With the session in
  UTC and no `USING` clause, Postgres does not rewrite the tables, but it rebuilds every index that contains one of the
  changed columns or names it in its predicate, such as the partial indexes on `"deletedAt" IS NULL`
  (`IDX_file_entity_active_updated`, `unique_file_version_number` and others). The access views and the
  `check_current_version` triggers depend on `deletedAt`, so the migration drops them and recreates them from their own
  definitions; permission checks wait until the transaction commits.

The columns of the previous `file_entity` layout (`date`, `recordingStartDate`, ...) stay `timestamp`. An older backend
that still writes them reaches `file_version_entity` through the `sync_legacy_file` trigger, which casts with the
session time zone; the Postgres image defaults to UTC.

`down` reverses each migration: the columns go back to `timestamp` (as UTC), `metadata."DATE"` to `timestamp` at midnight
UTC, and the new columns and indexes are dropped. Recording dates removed by `1797400000000` are not restored.

### Canceled Action State (`1797800000000`)

`1797800000000-rename-cancelled-action-state.ts` renames the value `CANCELLED` to `CANCELED` in `action_state_enum`
and `action_state_transition_state_enum` with `ALTER TYPE ... RENAME VALUE`, and rewrites the cause code
`CANCELLED_BY_USER` to `CANCELED_BY_USER` in `action.state_cause_code` and `action_state_transition."causeCode"`. `down`
does the reverse.

- `RENAME VALUE` changes only the catalog entry of the value. No table is rewritten and its run time does not depend
  on the number of actions. Rows, indexes and views keep pointing at the same value.
- Each rename is skipped when the old value is missing (`RENAME VALUE` fails then), so the migration also runs where
  the value was renamed by hand.
- The cause codes are plain `varchar` columns without an index, so each `UPDATE` scans `action` and
  `action_state_transition` once and takes row locks on the canceled rows only. Reads are not blocked. On an instance
  with millions of state transitions, expect seconds rather than milliseconds.
- The rename is not compatible with the backend and queue consumer that are still running: they write `CANCELLED`,
  which the enum no longer accepts, so canceling an action fails between `migration:run` and the deploy of the new
  services. Run the migration right before the deploy.

### System Audit Log (`1797900000000`)

`1797900000000-system-audit-log.ts` adds the table `system_event` (enum `system_event_type_enum`) for the admin changes
the instance-wide audit log shows next to file and access group events: changed instance settings and started
maintenance jobs. It also adds an index on `createdAt` to `file_event` and `access_group_event`, so the log reads each
table newest first.

- `system_event` starts empty; nothing is backfilled. The audit log shows file and access group events from before
  the migration and admin changes from the deploy on.
- The two indexes use `IF NOT EXISTS` under the generated names, so the migration also runs where they were created by
  hand.
- `CREATE INDEX` blocks writes to the table while it builds: uploads, downloads and other file events wait. Building
  the index over 1,000,000 rows takes about 0.3 s on a laptop, so on most instances the lock lasts well below a second.
- The old backend keeps working against the migrated schema; it does not know `system_event` and never writes to it.

### Account Hosted Domain (`1798000000000`)

`1798000000000-account-hosted-domain.ts` adds the nullable column `account."hostedDomain"`: the `hd` claim of the last
Google login, which entries with `google_hosted_domain` in the access config match (see
[Google Workspace Accounts](../access-control/base-concepts.md#google-workspace-accounts)).

- Existing accounts start with `null` and get their hosted domain at their next Google login. Until then they do not
  match entries with `google_hosted_domain`; entries without it are not affected.
- Adding a nullable column without a default only changes the catalog: the `ACCESS EXCLUSIVE` lock on `account` lasts
  milliseconds, whatever the number of accounts.
- The column is added with `IF NOT EXISTS`, so the migration also runs where it was added by hand.
- The old backend keeps working against the migrated schema; it does not read or write the column.

### User Email Changed Event (`1798100000000`)

`1798100000000-user-email-changed-event.ts` adds the value `USER_EMAIL_CHANGED` to `system_event_type_enum`. An admin
writes it when changing the email of a user from **Access control → Users**.

- Adding an enum value only changes the catalog. It takes no table lock and runs instantly on any instance.
- `ADD VALUE IF NOT EXISTS` lets the migration run where the value was added by hand.
- The old backend keeps working against the migrated schema; it never writes the new value.
- `down` deletes the `USER_EMAIL_CHANGED` events before it recreates the enum without the value.

### Hashed API Keys (`1798200000000`)

`1798200000000-hash-api-keys.ts` replaces the plaintext column `apikey."apikey"` with `keyDigest` (`bytea`, the
SHA-256 of the key) and `displayHint` (`varchar(16)`, e.g. `…3d4e`), and the unique index `unique_apikey_active` with
`unique_apikey_digest_active` on `keyDigest`, again only over keys that are not revoked.

- The digest of every existing key is computed in SQL from the lowercase UUID (`sha256(convert_to("apikey"::text,
'UTF8'))`), the same value the API computes from the key a client sends. Actions that run during the deploy keep
  their key.
- One `UPDATE` touches every row of `apikey`, one per action run, revoked keys included, under an `ACCESS EXCLUSIVE`
  lock until the transaction commits: no action can start and no action request can authenticate meanwhile. On a
  laptop the migration takes about 7.5 s for 1,000,000 keys. Dropping the column only changes the catalog, and the new
  index covers only the live keys.
- The migration is not compatible with the backend and queue consumer that are still running: the old backend looks
  keys up in the dropped column, so action requests fail, and the old queue consumer cannot create keys, so actions
  fail at start. Run the migration right before the deploy and deploy the API and the queue consumers together.
- `down` cannot restore the keys. It gives every key a new random `apikey` and revokes the keys that are still live,
  so running actions lose access.

### PDF and Image File Types (`1798300000000`)

`1798300000000-add-pdf-and-image-file-types.ts` adds `PDF`, `PNG`, `JPEG`, `WEBP` and `SVG` to
`file_entity_type_enum` and `file_version_entity_type_enum`, before `ALL`.

- Adding an enum value only changes the catalog. It takes no table lock and runs instantly on any instance.
- `ADD VALUE IF NOT EXISTS` lets the migration run where the values were added by hand.
- The old backend keeps working against the migrated schema; it rejects the new extensions on upload, so it never
  writes the new values.
- `down` refuses while any file or file version has one of the new types, then rewrites both tables to the previous
  enums.

### MCAP Attachment Index (`1798400000000`)

`1798400000000-mcap-attachment-index.ts` creates the table `mcap_attachment` (one row per attachment of a file
version, cascading with the version) and adds `attachmentIndexVersion` (`integer`, default 0) and
`unindexedAttachmentCount` (`integer`, nullable) to `file_version_entity`.

- The new table is empty, and both columns have constant defaults, which Postgres adds without rewriting
  `file_version_entity`. The migration runs instantly on any instance.
- The old backend and queue consumer keep working against the migrated schema; they never read the new table.
- Existing MCAP files stay at version 0 until the
  [attachment index backfill](../cron/CronJobs.md#attachment-index-backfill) reads them.
- `down` drops the table and both columns.

### Personal API Keys (`1798450000000`)

`1798450000000-personal-api-keys.ts` adds [personal API keys](../../usage/access-control/api-keys.md): the key type
`PERSONAL`, the columns `name`, `expiresAt`, `allProjects` and `lastUsed*` on `apikey`, the tables `apikey_project`,
`apikey_mission` (what a key reaches) and `apikey_request` (the request log, kept 90 days), the nullable column
`file_event."apiKeyUuid"` and the system events `API_KEY_CREATED`, `API_KEY_REGENERATED` and `API_KEY_REVOKED`.

- Every new column is nullable or has a constant default, so no table is rewritten.
- The index on `file_event."apiKeyUuid"` is built with a plain `CREATE INDEX`: it blocks writes to `file_event`
  (uploads, downloads, moves) for one scan of the table: on a laptop about 0.8 s for 3,000,000 file events.
- The old backend keeps working against the migrated schema; it never creates personal keys.
- `down` deletes the personal keys and the new system events before it recreates the enums without the new values.

### Session Client Address (`1798500000000`)

`1798500000000-session-last-used-ip.ts` adds the nullable column `lastUsedIp` (`character varying(64)`) to
`user_session`. It holds the client address of the sign-in or the last refresh.

- A nullable column without a default only changes the catalog. It takes a brief `ACCESS EXCLUSIVE` lock and runs
  instantly on any instance.
- Existing sessions keep `NULL` until their next refresh.
- The old backend keeps working against the migrated schema; it never reads or writes the column.

### Mission README File (`1798600000000`)

`1798600000000-add-mission-readme-file.ts` adds `mission.readmeFileUuid`, the file a mission shows as its README, with a
foreign key to `file_entity` (`ON DELETE SET NULL`) and the partial index `IDX_mission_readme_file`.

- The nullable column without a default only changes the catalog. Adding the foreign key checks the column, which is
  empty, and briefly blocks writes to `mission` and `file_entity`; the partial index starts empty.
- Every mission starts unmarked, so its `README.md` stays its README.
- `ADD COLUMN IF NOT EXISTS` and `CREATE INDEX IF NOT EXISTS` let the migration run where they were added by hand.
- The old backend keeps working against the migrated schema; it never reads or writes the column.

### Template Ownership (`1798700000000`)

`1798700000000-template-ownership.ts` gives `action_template` an owner (`ownerGroupUuid` or `ownerProjectUuid`, at most
one of them, both `ON DELETE SET NULL`) and a `visibility` (enum `action_template_visibility_enum`, `EVERYONE` or
`OWNER`).

- Every version of a template goes to the primary group of the user who saved its first version, and stays visible to
  everyone, so each creator keeps maintaining their templates and every user still sees them. System templates get no
  owner. Templates whose creator was deleted get no owner either; only administrators maintain those.
- `action_template` has one row per template version, so the backfill `UPDATE`, the two indexes and the check
  constraint take milliseconds even on a large instance. They lock only `action_template`, which blocks saving
  templates and launching actions for that time.
- The old backend keeps working against the migrated schema. Templates it creates between `migration:run` and the
  deploy get no owner and the visibility `EVERYONE`; only administrators maintain them until one gives them an owner.
  Run the migration right before the deploy.

### Auth Events (`1798730000000`)

`1798730000000-auth-events.ts` adds the table `auth_event` (enum `auth_event_type_enum`) for sign-ins, refused
sign-ins, sign-outs, ended sessions and approved or denied CLI logins, with indexes on `createdAt`,
(`actorUuid`, `createdAt`) and (`userUuid`, `createdAt`) and foreign keys to `user` (`ON DELETE SET NULL`).

- A new, empty table: no lock on existing tables, and it runs instantly on any instance. Nothing is backfilled.
- The old backend keeps working against the migrated schema; it never writes to `auth_event`.
- Every sign-in writes a row, so the table grows with the number of sign-ins (token refreshes write none). Kleinkram
  does not prune it; on a large instance, delete old rows by `createdAt` if you do not need them.

### File Events Outlive What They Name (`1798800000000`)

`1798800000000-file-event-keep-history.ts` turns every foreign key of `file_event` (`actorUuid`, `fileUuid`,
`missionUuid`, `actionUuid`) into `ON DELETE SET NULL`, so deleting an action run, file, mission or user keeps the
events that name it. It adds the nullable columns `missionName` and `actionName` and fills `actionName` from the
template of each event's action run.

- Replacing the foreign keys locks `file_event` against reads and writes until the migration commits, and re-adding
  each key scans the table. On a laptop with 3,000,000 file events, 300,000 of them from action runs, the migration
  takes about 15 s: 12 s for the `actionName` backfill, 2 s for the four keys.
- `missionName` stays empty on existing events. Missions are soft-deleted, so the log finds their names through the
  mission row; backfilling it would rewrite every row of `file_event` (about 2 minutes for 3,000,000 events).
- The old backend keeps working against the migrated schema; it never reads the new columns.
- `down` drops both columns and restores `ON DELETE CASCADE`. Events whose references were set to null stay, without
  them.

### Audit Event Request Origin (`1798850000000`)

`1798850000000-audit-event-request-origin.ts` adds the nullable columns `ipAddress` (`character varying(64)`) and
`userAgent` (`character varying(512)`) to `file_event`, `access_group_event` and `system_event`. They hold the client
address and user agent of the HTTP request that caused the event.

- Nullable columns without a default only change the catalog. One statement per table takes a brief `ACCESS EXCLUSIVE`
  lock and runs instantly on any instance, however many events it holds. The lock waits for queries already running on
  the table, such as a long audit log search, and blocks other reads and writes of the table while it waits.
- Existing events keep `NULL`, as do events of the queue consumer and of background jobs.
- `ADD COLUMN IF NOT EXISTS` lets the migration run where the columns were added by hand.
- The old backend keeps working against the migrated schema; it never reads or writes the columns.
- `down` drops the six columns.

### Download Links (`1798900000000`)

`1798900000000-download-links.ts` creates the table `download_link` (with foreign keys to `file_entity`,
`file_version_entity` and `user`) and adds `DOWNLOAD_LINK_CREATED` and `DOWNLOAD_LINK_USED` to `file_event_type_enum`.

- The table starts empty, and adding enum values only changes the catalog, so the migration runs instantly on any
  instance. The foreign keys briefly lock `file_entity`, `file_version_entity` and `user` against writes.
- Links created with **Copy public link** before the update are presigned storage URLs; they keep working until they
  expire, without entries in the audit log.
- The old backend keeps working against the migrated schema; it never reads or writes the table.
- `down` drops the table. The two enum values stay, because Postgres cannot drop an enum value.

### Audit Log Credential (`1799000000000`)

`1799000000000-audit-credential.ts` records on every audit log event what the request behind it authenticated with. It
creates the enum `audit_credential_kind` and adds the nullable columns `credentialKind` and `apiKeyName` to
`file_event`, `access_group_event` and `system_event`, and `apiKeyUuid` (foreign key to `apikey`, `ON DELETE SET NULL`,
indexed) to `access_group_event` and `system_event`; `file_event` already has it. It also adds the system event
`API_KEY_RENAMED`.

- The nullable columns without a default only change the catalog, also on a large `file_event`: each takes a brief
  `ACCESS EXCLUSIVE` lock and runs instantly.
- The indexes and foreign keys are built on `access_group_event` and `system_event` only, which stay small (admin and
  group changes). Building them scans each table once and blocks writes to it for that time.
- Events written before the migration keep `NULL`: the log shows no credential for them.
- The old backend keeps working against the migrated schema; it never reads or writes the columns.
- `down` deletes the `API_KEY_RENAMED` events before it recreates the enum without that value.

### Download Link Revocation (`1799100000000`)

`1799100000000-download-link-revoke.ts` adds the nullable columns `revokedAt` and `revokedByUuid` (with a foreign key
to `user`) to `download_link` and adds `DOWNLOAD_LINK_REVOKED` to `file_event_type_enum`.

- Nullable columns without a default and a new enum value only change the catalog, so the migration runs instantly.
  The foreign key briefly locks `user` against writes.
- `down` drops the two columns. The enum value stays.

### Project Events (`1799200000000`)

`1799200000000-project-events.ts` adds the table `project_event` (enum `project_event_type_enum`): the history of
projects, missions, their metadata, metadata fields, categories and project READMEs that the audit log of a project or
mission and the area _Projects_ of the instance-wide audit log show. Every reference (`projectUuid`, `missionUuid`,
`previousProjectUuid`, `actorUuid`, `apiKeyUuid`) has a foreign key with `ON DELETE SET NULL`, and the columns
`projectName` and `missionName` keep the names, so the history stays readable after a project or mission is gone.
`ipAddress`, `userAgent`, `credentialKind` and `apiKeyName` hold the request origin and credential, as on the other
audit tables.

- The table starts empty; nothing is backfilled. The history of projects and missions starts with the deploy.
- Creating the table and its indexes is instant. Adding the foreign keys takes a `SHARE ROW EXCLUSIVE` lock on `user`,
  `apikey`, `project` and `mission` for milliseconds, as the new table has no rows to check.
- The old backend keeps working against the migrated schema; it never reads or writes the table.

## Release Checklist

1. Merge all feature branches into `dev` and make sure the `Check Migrations` workflow is green.
2. Run `migration:show` against the target database and review the pending list.
3. Review each pending migration for backward compatibility with the backend version that is still running (adding columns, enum values or constraints is usually safe; dropping or renaming columns is not). Then run `migration:run` against the target database. Use an expand-and-contract rollout, deploying compatible application code first, when a migration is not safe to apply against the running version.
4. Deploy the new backend.
