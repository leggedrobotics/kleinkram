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

The API and the queue consumer are bundled with webpack and cannot find migrations by a file pattern, so
`migration/index.ts` lists every migration class. `migration:generate:clean` adds the new migration to it. After adding
or renaming a migration by hand, run `pnpm run migration:index`. The TypeORM CLI configurations below read the same
list.

### CI Enforcement

Robust pipelines require valid migrations. Our CI runs a check on every PR to `main` and `dev` that verifies:

1. `migration/index.ts` lists every file in `migration/migrations`.
2. All migrations are generated.
3. Current entities match the migration state.

**If CI fails:** You likely changed an entity but forgot to generate a migration. Run the clean generation command locally and commit the result. You can verify this locally before pushing (requires Docker, since the check spins up a temporary `postgres:19` container):

```bash
pnpm run migration:check
```

Note that some dependency upgrades change the schema TypeORM derives from unchanged entities (for example, TypeORM 1 changed the default `ON DELETE`/`ON UPDATE` behavior of many-to-many junction tables). In that case the check fails without any entity change; commit the generated migration under a descriptive name.

Read every generated migration before you commit it. An index that exists in the database but is not declared with
`@Index` on the entity shows up as a `DROP INDEX` in `up`.

### Fallback: Standard Generation

If Docker is unavailable or you prefer to generate migrations based on your local database state, you can use the standard TypeORM CLI commands. _Use with caution._

```bash
pnpm run typeorm migration:generate migration/migrations/migration-name -d migration/dev/migration.config.ts
```

## Deployments

The API runs the pending migrations when it starts, before it accepts requests:

- It takes the Postgres advisory lock `hashtext('kleinkram:migrations')` first. A second API process that starts at the
  same time waits for the lock and then finds nothing left to run.
- On a database without the `uuid-ossp` extension it creates the extension, which the first migration needs.
- All pending migrations run in one transaction. If one fails, none is applied, the API logs the error and exits, and
  the container restarts.
- The log names the migrations it runs (`Running 2 migration(s): ...`) and how long they took.

The queue consumer never runs migrations. It waits until the database holds every migration its version contains, and
logs `Waiting for N pending migration(s)` once a minute until then. Migrations of a newer version do not stop an older
queue consumer, so during a rolling update it keeps working against the new schema as long as the migrations are
compatible with it (see [Release Checklist](#release-checklist)).

With `DEV=true` TypeORM synchronizes the schema with the entities, and neither process runs or waits for migrations.

To run the migrations yourself, set `DB_SKIP_MIGRATIONS=true` on the API. It then waits for the pending migrations
like the queue consumer, until you apply them with the commands below.

## Running Migrations by Hand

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

TypeORM runs all pending migrations in a single transaction by default, as the API does at start-up, so any table lock
acquired by an earlier migration is held until the last pending migration commits. On a busy instance, running a batch
that includes schema changes and backfills can pause reads or writes of the running processes until the entire run
finishes.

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

## Release Checklist

1. Merge all feature branches into `dev` and make sure the `Check Migrations` workflow is green.
2. Run `migration:show` against the target database and review the pending list.
3. Review each pending migration for backward compatibility with the version that is still running: its queue
   consumers, and its API if the new one starts before the old one stops, keep working while the new API migrates
   (adding columns, enum values or constraints is usually safe; dropping or renaming columns is not). Use an expand-and-contract rollout, deploying compatible application code
   first, when a migration is not safe to apply against the running version.
4. For a release with a long or locking migration, back up the database and deploy at a quiet time.
5. Deploy the new version. The new API runs the migrations when it starts.
