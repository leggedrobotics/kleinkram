# API

The API is a NestJS application with TypeORM as an ORM. It is responsible for the business logic and the communication
with the database.

::: tip External Resources
Read the [NestJS Documentation](https://docs.nestjs.com/) and the [TypeORM Documentation](https://typeorm.io/#/).
:::

It has a direct connection to the Postgres database. It also has a direct connection to the Redis database to add items
to the queue.

In its environment variables it has the keys to access S3 (SeaweedFS) and can thus list and move files in it. It should never
download or upload files directly.

## Structure

The API lives in the `backend` directory. The `src` directory contains the source code; the entities, enums and
environment variables are shared with the queue processor in the `packages/backend-common` workspace package.

### Configuration Files

- `package.json` - Contains the dependencies and scripts for the application.
- `tsconfig.json` - Contains the configuration for the TypeScript compiler.
- `entrypoint.sh` - Starts the API in the container (watch mode and seeding in development builds).
- `migration/` - The TypeORM migrations, see [Database Migration](../migrations/migrations.md).
- The Docker image is built from `docker/backend.Dockerfile` in the repository root.

### Source Code

| Directory               | Description                                                                                        |
| ----------------------- | -------------------------------------------------------------------------------------------------- |
| `src/endpoints/<name>/` | One NestJS module per resource (`project`, `mission`, `file`, `action`, ...), with its controller. |
| `src/endpoints/auth/`   | Login strategies (Google, GitHub, fake OAuth for development), JWT handling and the access guards. |
| `src/services/`         | The business logic, shared by the controllers.                                                     |
| `src/routing/`          | Middlewares, interceptors, exception filters and pipes that apply to every request.                |
| `src/serialization/`    | Helpers that turn entities into the DTOs of `packages/api-dto`.                                    |

Each entity inherits from the `BaseEntity` class. This class adds basic fields like `uuid`, `createdAt`, `deletedAt`,
and `updatedAt`.

::: info Soft deletes
The `deletedAt` field is used for soft deletes: deleting an entity sets the field to the current date instead of
removing the row, and TypeORM leaves such rows out of queries.
:::

The storage system uses a bucket-based abstraction (`IStorageBucket`). Specific buckets (e.g., `DataStorageBucket`, `ArtifactStorageBucket`) are injected into services to handle object storage. This abstracts away the underlying provider (S3/SeaweedFS).

### Middlewares

Every request passes through these middlewares (`src/routing/middlewares/`):

- `request-tracking.ts` - Runs first. Gives the request its request ID (see [Request IDs](#request-ids)), returns it in
  the `X-Request-Id` header and writes one access log line per request once the response is done.
- `response-compression.ts` - Compresses responses, see `API_COMPRESSION_ENABLED` in the
  [Environment Variables](../environment-variables.md).
- `request-origin-middleware.service.ts` - Holds the client address and user agent of the request for the audit log, so
  the audit services record them on every event the request causes.
- `request-context-middleware.service.ts` - Gives the request a context of its own (`request-context.ts` in
  `packages/backend-common`, an `AsyncLocalStorage`). The API key middleware and the JWT strategy store in it what the
  request authenticated with; `AuditCredentialSubscriber`, a TypeORM subscriber, writes that onto every row inserted
  into `file_event`, `access_group_event` and `system_event`. Rows written outside a request (the worker, scheduled
  jobs) get `SYSTEM`.
- `api-key-resolver-middleware.service.ts` - Resolves the API key (cookie or `x-api-key` header) to its user by the
  SHA-256 digest of the key; a malformed or unknown key gets `401`.
- `audit-logger-middleware.service.ts` - Records the requests an action makes with its API key (cookie or header) in
  the action's audit log, using the key `api-key-resolver-middleware.service.ts` resolved. Each entry is written once
  the response is sent; for a download it holds the size of the version the download handler served. Entries are
  appended in SQL, so concurrent requests keep all their entries.
- `nul-character-middleware.service.ts` - Rejects requests whose query or JSON body contains a NUL character.
- `cross-origin-protection-middleware.service.ts` - Rejects state-changing requests (any method but `GET`, `HEAD` and
  `OPTIONS`) that a browser sends from a page other than the web app (`FRONTEND_URL`) or the API itself
  (`BACKEND_URL`), with `403`. It decides by the `Sec-Fetch-Site` and `Origin` headers, like Go's
  `http.CrossOriginProtection`. The session cookies are `SameSite=Strict`, but every subdomain of the site counts as
  same-site and would send them. Clients that send neither header (CLI, SDK, actions, webhooks) are not browsers and
  pass. Webhooks under `/hooks/` are exempt, since the secret in their URL authenticates them.
- `version-checker-middleware.service.ts` - Rejects clients that name an unsupported version in
  `kleinkram-client-version` with `426 Upgrade Required`.

Every response carries `kleinkram-version` (the API version) and `kleinkram-min-client-version` (`MIN_CLIENT_VERSION`).
The web app sends no version header, so its reads need no CORS preflight. It compares its build with these headers:
an API older than the minimum shows a reload prompt, a newer API a banner that offers to reload.

## Development

The API should remain stateless (besides the database connections). This will allow parallelization and scaling of the
API.

The API should never handle files directly. These files can be too large and slow down the API. Instead, the API
issues temporary credentials for S3 so that files are directly uploaded to & downloaded from S3.

Similarly, the API should never do heavy processing. Tasks that require this should be offloaded to the queue processor
through the `QueueService`.

Use ESLint and Prettier to format the code. The code should be formatted before committing. The code should be
linted before pushing. The code should be tested before merging.

### Logging and Tracing

`src/logger.ts` is a Winston logger that writes to the console and sends the logs to Loki. `src/instrumentation.ts`
sets up OpenTelemetry and is built into its own file, `dist/instrumentation.js`, which Node loads with
`node --require ./dist/instrumentation.js dist/main.js` before the application. It names each server span after the
matched route (`GET /files/:uuid`). What a trace contains is described under [Tempo](./infrastructure.md#tempo).
Prometheus metrics are served at `/metrics`, which skips the client version check so Prometheus can scrape it. See
[Infrastructure](./infrastructure.md) for the observability stack.

### Request IDs

Every response carries a request ID in the `X-Request-Id` header: 32 lowercase hexadecimal characters. It is the trace
ID of the request's server span, so the same value finds the trace in Tempo and every log line of the request in Loki,
where the logger records it as `trace_id`. With tracing disabled (`OTEL_SDK_DISABLED=true`) the API generates a random
ID of the same form, and the log lines still carry it. `src/routing/request-id.ts` holds the ID for the rest of the
request in an `AsyncLocalStorage`.

JSON error responses repeat the ID as `requestId` in the body (`ErrorResponseDto` in `packages/api-dto`), for clients
behind a proxy that does not pass the header on. The CORS setup in `src/main.ts` exposes `X-Request-Id` to the browser,
together with `kleinkram-version`, `Date` and `Retry-After`. The web UI and the CLI show the ID on every failed request,
so users can quote it when they report a problem.

For every request except `OPTIONS`, `/metrics` and `/api/health`, `request-tracking.ts` writes one `info` line once the
response is done, with these fields:

| Field         | Content                                                                          |
| ------------- | -------------------------------------------------------------------------------- |
| `trace_id`    | The request ID.                                                                  |
| `method`      | The HTTP method.                                                                 |
| `path`        | The path without the query string, with the token of a download link masked.     |
| `route`       | The route that matched, e.g. `/files/:uuid`; missing if no route matched.        |
| `status`      | The status code of the response.                                                 |
| `duration_ms` | The time from receiving the request to the end of the response, in milliseconds. |
| `user_uuid`   | The signed-in user, or the user of the API key; missing for anonymous requests.  |
| `aborted`     | `true` if the client closed the connection before the response was complete.     |

## Authentication

Users log in with Google, GitHub or, in development, the fake OAuth provider (`src/endpoints/auth/*.strategy.ts`). The
API then sets a session cookie; the CLI uses the same session through a device login. Actions authenticate with an
API key (a cookie or the `x-api-key` header) that is only valid for their own mission while they run.

Endpoints declare who may call them with the decorators from `src/endpoints/auth/roles.decorator.ts`, for example:

| Decorator                                                        | Allows                                                             |
| ---------------------------------------------------------------- | ------------------------------------------------------------------ |
| `@LoggedIn()`                                                    | Any logged-in user or action API key.                              |
| `@UserOnly()`                                                    | Logged-in users, but not action API keys.                          |
| `@AdminOnly()`                                                   | Admins.                                                            |
| `@CanCreate()`                                                   | Users who may create projects (admins, affiliation group members). |
| `@CanReadProject()`, `@CanWriteProject()`, `@CanDeleteProject()` | Users with that right on the project in the request.               |
| `@CanReadMission()`, ...                                         | The same for missions, files, actions and access groups.           |

See [Access Control](../access-control/base-concepts.md) for how the rights are computed.
