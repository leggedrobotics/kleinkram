# Environment Variables

This document lists the environment variables used to configure the Kleinkram application. These variables are typically
defined in a `.env` file in the root directory. The compose files set some of them per service (e.g. `REDIS_HOST`,
`ACCESS_CONFIG_PATH`), overriding `.env`.

The **Default** column shows the value from the committed `.env`, or the fallback in the code. `-` means there is
neither. The variables marked _Optional_ can be left unset.

## Server Configuration

| Variable                  | Description                                                                                                                                                                                                                                                                                                        | Default |
| :------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------ |
| `SERVER_PORT`             | The port on which the backend server listens.                                                                                                                                                                                                                                                                      | `3000`  |
| `API_COMPRESSION_ENABLED` | Optional. Compress API responses larger than 1 KB with Brotli or gzip, depending on the client's `Accept-Encoding`. Set to `false` if a reverse proxy in front of the API already compresses responses.                                                                                                            | `true`  |
| `TRUST_PROXY`             | Optional. The reverse proxies in front of the API whose `X-Forwarded-For` entries the API believes: their number (e.g. `1`) or their addresses and subnets (e.g. `10.0.0.0/8, loopback`). Unset, the API takes the client address from the connection, which behind a proxy is the proxy's own. `true` is refused. | -       |

Compression runs in the API server itself, so every deployment gets it without proxy configuration. Server-sent
events (`text/event-stream`) are never compressed, and a client can opt out for a single request by sending the
`x-no-compression` header.

The API uses the client address for the list of sessions, the audit log and the rate limits of webhooks. Behind a reverse
proxy, set `TRUST_PROXY` so it takes the address from `X-Forwarded-For`, skipping the trusted proxies from the right.
Trust only proxies that append the address they received to `X-Forwarded-For` (Traefik, nginx with
`$proxy_add_x_forwarded_for` and Caddy do), and keep the API port unreachable except through them: a client that
reaches the API directly could otherwise name any address.

## Background Jobs

| Variable                            | Description                                                                                                                                                                                                                                                                                                                                                                                         | Default |
| :---------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------ |
| `TOPIC_STATS_BACKFILL`              | Optional. Set to `true` to let the queue consumer compute per-topic statistics (first and last seen, coverage, frequency) for files ingested before they were stored, and to index `.log` files uploaded before logs were indexed, 1,000 files per hour. See [Cron Jobs](./cron/CronJobs.md#topic-stats-backfill).                                                                                  | `false` |
| `ATTACHMENT_INDEX_BACKFILL`         | Optional. Set to `true` to let the queue consumer index the attachments of MCAP files uploaded before attachments were indexed, 1,000 files per hour, reading only their summary section. See [Cron Jobs](./cron/CronJobs.md#attachment-index-backfill).                                                                                                                                            | `false` |
| `MCAP_SUMMARY_READ_TIMEOUT_SECONDS` | Optional. How long the queue consumer may take to read the summary section of an uploaded MCAP file, including the heads of its attachments, in seconds (above 0, at most 2147483). A file that takes longer is marked _Error_; one whose attachments alone take longer is stored without attachments. The summary is a small part of any recording, so the limit does not depend on the file size. | `300`   |

## Service URLs

These URLs are used for communication between services and for generating links.

| Variable       | Description                                                                                                                                                                                                           | Default                 |
| :------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------- |
| `FRONTEND_URL` | The URL where the frontend application is accessible. Its origin is the only one CORS and the cross-origin check accept for the web app, so it must match the address in the browser exactly (scheme, host and port). | `http://localhost:8003` |
| `DOCS_URL`     | The URL where the documentation site is accessible.                                                                                                                                                                   | `http://localhost:4000` |
| `BACKEND_URL`  | The URL where the backend API is accessible.                                                                                                                                                                          | `http://localhost:3000` |
| `REDIS_HOST`   | Optional. Hostname of the Redis server holding the queues.                                                                                                                                                            | `localhost`             |
| `LOKI_URL`     | Optional. Base URL of the Loki instance storing action logs.                                                                                                                                                          | `http://loki:3100`      |

::: warning Use https outside local development
Except on `localhost`, Kleinkram must be served over https. The login cookies are always marked `Secure`, so
browsers only send them over https (or to `http://localhost`), and the CLI refuses plain `http://` servers. On a
plain http address other than `localhost`, logging in does not work.
:::

## Tracing

The API server and the queue consumer read the standard
[OpenTelemetry variables](https://opentelemetry.io/docs/specs/otel/configuration/sdk-environment-variables/). All are
optional. See [Tempo](./application-structure/infrastructure.md#tempo) for what a trace contains.

| Variable                             | Description                                                                                                                                  | Default                 |
| :----------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT`        | Optional. Base URL of the OTLP/HTTP receiver; `/v1/traces` is appended.                                                                      | `http://tempo:4318`     |
| `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` | Optional. Full URL for the traces. Takes precedence over `OTEL_EXPORTER_OTLP_ENDPOINT`.                                                      | -                       |
| `OTEL_TRACES_SAMPLER`                | Optional. Which traces to keep, e.g. `parentbased_traceidratio` to keep a share of them.                                                     | `parentbased_always_on` |
| `OTEL_TRACES_SAMPLER_ARG`            | Optional. The share of traces to keep for the ratio samplers, between `0` and `1`.                                                           | `1`                     |
| `OTEL_SDK_DISABLED`                  | Optional. Set to `true` to turn tracing off, e.g. on an instance without an OTLP receiver. Responses and log lines still carry a request ID. | `false`                 |
| `OTEL_RESOURCE_ATTRIBUTES`           | Optional. Attributes added to every trace, as `key=value` pairs separated by commas.                                                         | -                       |
| `OTEL_SERVICE_NAME`                  | Optional. Replaces the service name `backend` or `queue-consumer`.                                                                           | -                       |

Every trace carries the resource attributes `service.name` (`backend` or `queue-consumer`), `service.namespace`
(`kleinkram`) and `service.version` (the release, e.g. `0.71.3`). Set the deployment environment with
`OTEL_RESOURCE_ATTRIBUTES=deployment.environment.name=production` so that instances sharing a tracing backend can be told
apart; the development compose file sets `development`. Values in `OTEL_RESOURCE_ATTRIBUTES` and `OTEL_SERVICE_NAME`
take precedence over the ones Kleinkram sets.

## S3 Configuration (Object Storage)

Configuration for SeaweedFS (or S3-compatible storage), which is used for object storage.

| Variable                         | Description                                                                                                                                                                                                                                                                            | Default                                                                                        |
| :------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------- |
| `S3_ACCESS_KEY`                  | The access key for S3 clients.                                                                                                                                                                                                                                                         | `pMEKIOCnYJhmssiKZDGU`                                                                         |
| `S3_SECRET_KEY`                  | The secret key for S3 clients. The API refuses to start with a placeholder (`CHANGE-ME`, `changeme`, `secret`, `password`).                                                                                                                                                            | `ECnXGyUR5ZrPsxeD5JEWxtI1CMZFMJ8kTJMMAQ5B`                                                     |
| `S3_DATA_BUCKET_NAME`            | The bucket name for main data storage.                                                                                                                                                                                                                                                 | `data`                                                                                         |
| `S3_DB_BUCKET_NAME`              | Bucket for database dumps (created by SeaweedFS, written by the deployment's backup job).                                                                                                                                                                                              | `dbdumps`                                                                                      |
| `S3_ARTIFACTS_BUCKET_NAME`       | The bucket name for build artifacts.                                                                                                                                                                                                                                                   | `artifacts`                                                                                    |
| `S3_SCRIPTS_BUCKET_NAME`         | Optional. The bucket name for single-file action scripts.                                                                                                                                                                                                                              | `action-scripts`                                                                               |
| `S3_ENDPOINT`                    | The S3 address that clients outside Docker (browsers, the CLI, action containers) use.                                                                                                                                                                                                 | `localhost`                                                                                    |
| `S3_FILER_ENDPOINT`              | Optional. The SeaweedFS filer, used to move a confirmed upload to its final key without copying it. The API also reads the storage capacity from the filer's gRPC port, its HTTP port plus 10000 (see [Storage Capacity](./application-structure/infrastructure.md#storage-capacity)). | `S3_ENDPOINT_INTERNAL` on port 8888                                                            |
| `S3_ENDPOINT_INTERNAL`           | Optional. The S3 address the API and the queue consumer use inside the Docker network.                                                                                                                                                                                                 | `seaweedfs:9000`                                                                               |
| `S3_REGION`                      | Optional. Region for requesting temporary upload credentials (STS). The S3 clients always use `us-east-1`.                                                                                                                                                                             | `us-east-1`                                                                                    |
| `SEAWEEDFS_COMPACTION_MBPS`      | Optional. Speed limit in MB/s for compacting a volume (see [Reclaiming Deleted Space](./application-structure/infrastructure.md#reclaiming-deleted-space-vacuum)).                                                                                                                     | `50`                                                                                           |
| `SEAWEEDFS_VOLUME_SIZE_LIMIT_MB` | Optional. Size in MiB at which SeaweedFS stops writing to a volume (`-master.volumeSizeLimitMB`), set on the `seaweedfs` service (see [Storage Capacity](./application-structure/infrastructure.md#storage-capacity)).                                                                 | `1024` for a new instance; an existing instance keeps the limit its volumes were written under |
| `SEAWEEDFS_VOLUME_GROWTH_COUNT`  | Optional. Number of volumes SeaweedFS creates at once when a bucket needs a new one, set on the `seaweedfs` service.                                                                                                                                                                   | `2`                                                                                            |
| `SEAWEEDFS_AUDIT_LOG_CONFIG`     | Optional. Path, inside the `seaweedfs` container, to a Fluent config file; SeaweedFS then sends one record per S3 request there (see [S3 Access Log](./application-structure/infrastructure.md#s3-access-log)).                                                                        | unset (off)                                                                                    |

The `seaweedfs-vacuum` service in `self-hosting/docker-compose.yml` (see
[Reclaiming Deleted Space](./application-structure/infrastructure.md#reclaiming-deleted-space-vacuum)) reads:

| Variable                             | Description                                                                                                                                                 | Default            |
| :----------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------- |
| `SEAWEEDFS_VACUUM_SCHEDULE`          | Optional. Cron schedule of the nightly compaction.                                                                                                          | `0 3 * * *`        |
| `SEAWEEDFS_VACUUM_GARBAGE_THRESHOLD` | Optional. Share of deleted data above which the nightly run compacts a volume.                                                                              | `0.15`             |
| `SEAWEEDFS_VACUUM_MAX_ATTEMPTS`      | Optional. Maximum `volume.vacuum` sweeps per nightly run when writable volumes remain above the threshold after an early stop.                              | `5`                |
| `SEAWEEDFS_VACUUM_TZ`                | Optional. Time zone of the schedule, as a POSIX TZ rule (the image has no time zone database), e.g. `CET-1CEST,M3.5.0,M10.5.0/3` for Central European time. | `UTC`              |
| `LOKI_URL`                           | Optional. Loki to push each run's result line to (`job="seaweedfs-vacuum"`); empty turns the push off.                                                      | `http://loki:3100` |

## Database Configuration

Configuration for the PostgreSQL database.

| Variable           | Description                                                                                                                                                                                                                                 | Default                                                               |
| :----------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------- |
| `DB_HOST`          | The hostname of the database server.                                                                                                                                                                                                        | `database`                                                            |
| `DB_PORT`          | The port of the database server.                                                                                                                                                                                                            | `5432`                                                                |
| `DB_DATABASE`      | The name of the database.                                                                                                                                                                                                                   | `dbname`                                                              |
| `DB_USER`          | The database username.                                                                                                                                                                                                                      | `dbuser`                                                              |
| `DB_PASSWORD`      | The database password. The API refuses to start with a placeholder (`CHANGE-ME`, `changeme`, `secret`, `password`).                                                                                                                         | `dbuserpass`                                                          |
| `DB_POOL_SIZE`     | Optional. Maximum number of connections each API or queue consumer process opens to the database. Set it per service: every queue consumer replica opens its own pool, so the database must accept the API's pool plus one pool per worker. | `20` for the API, `10` for the queue consumer                         |
| `DB_SSL`           | Optional. Set to `true` to connect to the database over TLS when seeding. The API and the queue consumer never use TLS.                                                                                                                     | `false`                                                               |
| `DATA_SOURCE_NAME` | Connection string for the `postgres-exporter` of the local compose setup (Prometheus metrics). Kleinkram itself uses the `DB_*` variables.                                                                                                  | `postgresql://dbuser:dbuserpass@database:5432/dbname?sslmode=disable` |
| `DEV`              | Set to `true` to enable development features (verbose logging, etc.).                                                                                                                                                                       | `true`                                                                |

## Seeding Configuration

| Variable | Description                                                               | Default |
| :------- | :------------------------------------------------------------------------ | :------ |
| `SEED`   | Set to `true` to populate the database with initial seed data on startup. | `true`  |

## Authentication Configuration

| Variable                              | Description                                                                                                                                                                                                                                                                                                                     | Default                       |
| :------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :---------------------------- |
| `VITE_USE_FAKE_OAUTH_FOR_DEVELOPMENT` | Set to `true` to enable the mock OAuth provider for local dev. Read by the API and, at build time, by the web app.                                                                                                                                                                                                              | `true`                        |
| `GOOGLE_KEY_FILE`                     | Path to the Google Cloud service account key file. Needed to import Google Drive folders; see [Self-Hosting](./self-hosting.md#google-drive-import).                                                                                                                                                                            | `google-service-account.json` |
| `GOOGLE_DRIVE_IMPORT_ENABLED`         | Optional. Set to `true` to let users import files and folders from Google Drive. Read by the API; the web app gets it from the API.                                                                                                                                                                                             | `false`                       |
| `GOOGLE_CLIENT_ID`                    | Optional. Google OAuth Client ID. Google login is off without it.                                                                                                                                                                                                                                                               | -                             |
| `GOOGLE_CLIENT_SECRET`                | Optional. Google OAuth Client Secret.                                                                                                                                                                                                                                                                                           | -                             |
| `GITHUB_CLIENT_ID`                    | Optional. GitHub OAuth Client ID. GitHub login is off without it.                                                                                                                                                                                                                                                               | -                             |
| `GITHUB_CLIENT_SECRET`                | Optional. GitHub OAuth Client Secret.                                                                                                                                                                                                                                                                                           | -                             |
| `OIDC_ISSUER`                         | Optional. Issuer of an OpenID Connect provider, exactly as its discovery document states it (e.g. `https://sso.example.org/realms/staff`). https only, except on `localhost`. OIDC login is on when this, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` are set; see [Self-Hosting](./self-hosting.md#sign-in-with-openid-connect). | -                             |
| `OIDC_CLIENT_ID`                      | Optional. Client ID of Kleinkram at the OpenID Connect provider.                                                                                                                                                                                                                                                                | -                             |
| `OIDC_CLIENT_SECRET`                  | Optional. Client secret of Kleinkram at the OpenID Connect provider.                                                                                                                                                                                                                                                            | -                             |
| `OIDC_DISPLAY_NAME`                   | Optional. Name of the OpenID Connect provider on the login button ("Login with …").                                                                                                                                                                                                                                             | `SSO`                         |
| `OIDC_TOKEN_ENDPOINT_AUTH_METHOD`     | Optional. How the API authenticates at the token endpoint of the OpenID Connect provider: `client_secret_basic` (HTTP Basic header) or `client_secret_post` (client ID and secret in the request body). Must match the client at the provider. With OIDC login configured, the API refuses to start with another value.         | `client_secret_basic`         |
| `OIDC_ASSUME_EMAIL_VERIFIED`          | Optional. Set to `true` if the provider omits the `email_verified` claim but only issues addresses it verified. An `email_verified` of `false` is refused regardless.                                                                                                                                                           | `false`                       |

### Access Config

| Variable             | Description                                                                                                                                                                                                                                                                                                                                                                                                            | Default                                             |
| :------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------- |
| `ACCESS_CONFIG_PATH` | Path (inside the container) to the `access_config.json` that defines the affiliation groups and whether external users may sign in (`allow_external_users`, see [Access Control](./access-control/base-concepts.md#restricting-sign-in-to-internal-users)). Required: the backend refuses to start without a valid config. The compose files set it to `/app/config/access_config.json`.                               | `/app/backend/access_config.dev.json` (from `.env`) |
| `ACCESS_CONFIG_FILE` | Host path of the deployment's `access_config.json`, mounted by `self-hosting/docker-compose.yml`.                                                                                                                                                                                                                                                                                                                      | `./access_config.json`                              |
| `JWT_SECRET`         | Root secret from which the API derives the keys for access tokens, refresh tokens and Foxglove links. At least 32 characters; generate one with `openssl rand -hex 32`. The API refuses to start with a shorter value, a placeholder (`CHANGE-ME`, `changeme`, `secret`, `password`), or the value of the tracked `.env` unless `DEV` is `true`. Changing it signs every user out and invalidates open Foxglove links. | `dev-only-jwt-secret-do-not-use-in-deployments`     |

## Docker & Registry Configuration

| Variable                   | Description                                                                                                                                                                                                                                                                                                                  | Default                                      |
| :------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------- |
| `DOCKER_HUB_USERNAME`      | Username for Docker Hub authentication. Leave it and the password empty to pull public images without a login.                                                                                                                                                                                                               | -                                            |
| `DOCKER_HUB_PASSWORD`      | Password for Docker Hub authentication. Leave it and the username empty to pull public images without a login.                                                                                                                                                                                                               | -                                            |
| `DOCKER_HUB_NAMESPACE`     | Optional. Restricts allowed Docker images to one Docker Hub namespace (see [Writing Actions](../usage/actions/write-actions.md#push-actions-to-docker-hub)). Read by the API and the queue consumer when they start; set it on both. The web app gets it from the API. The old name `VITE_DOCKER_HUB_NAMESPACE` still works. | -                                            |
| `ARTIFACTS_UPLOADER_IMAGE` | Docker image used for uploading artifacts. Use the image of the same Kleinkram version as the queue consumer.                                                                                                                                                                                                                | `rslethz/kleinkram:artifact-uploader-latest` |
| `SYSTEM_ACTION_IMAGE_TAG`  | Optional. Tag suffix of the images of system actions, e.g. `dev` for `rslethz/action:recover-mcap-dev`. Set `dev` on a queue consumer that runs a build of the `dev` branch without `DEV=true`.                                                                                                                              | `dev` if `DEV` is `true`, else `latest`      |
| `DOCKER_GID`               | The group ID of the docker group on the host system (`stat -c '%g' /var/run/docker.sock`). The compose files fall back to `999`.                                                                                                                                                                                             | `984`                                        |

## Web App (Build Time)

The web app is a static build: these variables are read when it is built, not when it runs. `BACKEND_URL`
and `VITE_USE_FAKE_OAUTH_FOR_DEVELOPMENT` from above are read too.

| Variable                      | Description                                                                                                                                                                                                                                                        | Default                     |
| :---------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------- |
| `VITE_S3_ENDPOINT`            | The S3 address the browser uploads to. Required unless `BACKEND_URL` contains `localhost`.                                                                                                                                                                         | `http://localhost:9000`     |
| `VITE_DOCS_URL`               | Optional. The documentation site linked from the web app.                                                                                                                                                                                                          | `https://kleinkram.io/docs` |
| `VITE_STATUS_PAGE_URL`        | Optional. An uptime status page, linked in the footer and in the banner shown when the server is unreachable. Unset, the web app hides both links.                                                                                                                 | -                           |
| `VITE_ATTACHMENT_SANDBOX_URL` | Optional. The address of `attachment-sandbox.html` on a host of its own, where HTML attachments may load resources from the internet; see [Attachment Sandbox](./self-hosting.md#attachment-sandbox). Unset, or on the origin of the web app, they render offline. | -                           |

A Docker build (`docker/frontend.Dockerfile`) does not read `.env` and only takes these build arguments: `BACKEND_URL`,
`VITE_S3_ENDPOINT`, `VITE_STATUS_PAGE_URL`, `VITE_ATTACHMENT_SANDBOX_URL`, `GIT_BRANCH` and `GIT_COMMIT`.
`docker-bake.hcl` and `self-hosting/docker-compose.yml` fill `VITE_S3_ENDPOINT` from `S3_ENDPOINT`,
`VITE_STATUS_PAGE_URL` from `STATUS_PAGE_URL` and `VITE_ATTACHMENT_SANDBOX_URL` from `ATTACHMENT_SANDBOX_URL`. To set another variable in the image, add an `ARG` and `ENV` for it to the Dockerfile and pass it
in both files.

## Build and Compose

| Variable              | Description                                                                                                                                                                                                                                                                                                                                                | Default |
| :-------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------ |
| `GIT_COMMIT`          | Optional. Commit hash, a build argument of the web app, API and queue consumer images; `docker-bake.hcl` passes it to all three. The API and queue consumer images carry it as the `org.opencontainers.image.revision` label. The queue consumer stores it with each action runner (`unknown` if unset); set at run time, it overrides the build argument. | -       |
| `USER_ID`, `GROUP_ID` | User and group ID the development images run as, so files written to mounted volumes belong to you.                                                                                                                                                                                                                                                        | `1000`  |
| `DEVBUILD`            | Set by the compose files. `true` starts the API in watch mode, generates the API docs and, with `SEED=true`, seeds the database.                                                                                                                                                                                                                           | -       |

## Self-Hosting

`self-hosting/docker-compose.yml` reads these from `self-hosting/.env` (see [Self-Hosting](./self-hosting.md)), in
addition to the variables above. `docker-bake.hcl` reads `DOCKER_NAMESPACE`, `CHANNEL` and `VERSION` when it builds
the images.

| Variable                  | Description                                                                                                   | Default          |
| :------------------------ | :------------------------------------------------------------------------------------------------------------ | :--------------- |
| `KLEINKRAM_VERSION`       | Release whose images are pulled, e.g. `0.68.2`. Check out the tag `v<version>`, the web app is built from it. | -                |
| `DOCKER_NAMESPACE`        | Docker Hub namespace (or `registry/namespace`) of the Kleinkram images.                                       | `rslethz`        |
| `CHANNEL`                 | `docker-bake.hcl` only. Tag suffix of the moving tags: `dev` for the `dev` branch, `latest` for `main`.       | `dev`            |
| `VERSION`                 | `docker-bake.hcl` only. Optional. Also tags every image with `<service>-<version>`.                           | -                |
| `BIND_ADDRESS`            | Interface the ports are published on.                                                                         | `127.0.0.1`      |
| `API_PORT`                | Host port of the API.                                                                                         | `3000`           |
| `FRONTEND_PORT`           | Host port of the web app.                                                                                     | `8003`           |
| `ATTACHMENT_SANDBOX_PORT` | Host port of the attachment sandbox host.                                                                     | `8004`           |
| `DOCS_PORT`               | Host port of the documentation.                                                                               | `4000`           |
| `S3_PORT`                 | Host port of the SeaweedFS S3 API.                                                                            | `9000`           |
| `STATUS_PAGE_URL`         | Optional. Passed to the web app build as `VITE_STATUS_PAGE_URL`.                                              | -                |
| `ATTACHMENT_SANDBOX_URL`  | Optional. Passed to the web app build as `VITE_ATTACHMENT_SANDBOX_URL`.                                       | -                |
| `SEAWEEDFS_DATA`          | Named volume or host directory for the SeaweedFS data.                                                        | `seaweedfs_data` |
| `GRAFANA_PORT`            | Host port of Grafana (`observability` profile).                                                               | `9050`           |
| `GRAFANA_ADMIN_PASSWORD`  | Password of the Grafana user `admin` (`observability` profile).                                               | -                |
