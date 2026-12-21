# Self-Hosting

The `self-hosting/` directory of the repository runs Kleinkram on a single Docker host: the API, the queue consumer
that runs the actions, the web app, the documentation, PostgreSQL, Redis, SeaweedFS as object storage and Loki for the
action logs. Prometheus, Tempo and Grafana are an optional profile.

## Requirements

- A Linux host with Docker Engine and the Compose plugin. The queue consumer starts the action containers through the
  host's Docker socket.
- Disk space for the uploaded files (SeaweedFS) and the database.
- A reverse proxy with TLS in front of the published ports. Except on `localhost`, Kleinkram must be served over https
  (see [Environment Variables](./environment-variables.md#service-urls)). Give the web app, the API, the S3 API and the
  documentation a host name each, for example `kleinkram.example.org`, `api.kleinkram.example.org`,
  `s3.kleinkram.example.org` and `docs.kleinkram.example.org`.
- An OAuth app at Google or GitHub, or a client at an OpenID Connect provider, for sign-in (callback
  `https://<api host>/auth/google/callback`, `https://<api host>/auth/github/callback` or
  `https://<api host>/auth/oidc/callback`, see [Sign-In with OpenID Connect](#sign-in-with-openid-connect)).

## Sign-In with OpenID Connect

Besides Google and GitHub, Kleinkram can sign users in with one OpenID Connect provider, such as Keycloak, Authentik,
Authelia, Zitadel, GitLab, Okta or Auth0. At the provider, create a confidential client for the authorization code flow
with:

- the redirect URI `https://<api host>/auth/oidc/callback`,
- the scopes `openid`, `email` and `profile`,
- client authentication with the client secret in an HTTP Basic header (`client_secret_basic`),
- PKCE with `S256`, if the provider asks.

For a client that only accepts the secret in the request body, set
`OIDC_TOKEN_ENDPOINT_AUTH_METHOD=client_secret_post`. That also helps when a provider refuses a client ID or secret with
special characters in the Basic header: the API URL-encodes them there, as RFC 6749 requires, and not every provider
decodes them.

Then set `OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET` in `.env` (see
[Environment Variables](./environment-variables.md#authentication-configuration)). `OIDC_ISSUER` must be exactly the
`issuer` of the provider's discovery document at `<issuer>/.well-known/openid-configuration`, including or omitting a
trailing slash as the document does. The API reads that document on the first login and once at start, and logs a
wrong configuration as `OIDC discovery for … failed`.

The browser and the API reach the provider under the same issuer address, so it has to be an https address both can
resolve. Plain http is only accepted for `localhost`, which inside the API container is the container itself; to try
the login against a provider on your own machine, put it behind an https address, e.g. a tunnel.

Kleinkram identifies an OIDC account by the issuer and the `sub` claim. Changing `OIDC_ISSUER` to another provider gives
every user a new account on their next login, which is refused while the email still belongs to the user of the old
account.

The provider decides who joins which affiliation group through the email it reports, so only addresses it marks with
`email_verified: true` count, as with Google and GitHub (see
[Access Control](./access-control/base-concepts.md#openid-connect-accounts)). For a provider that omits the claim but
only issues addresses it verified itself, set `OIDC_ASSUME_EMAIL_VERIFIED=true`. Do not set it for a provider where users
can enter or change their own email address without confirming it: they could then claim an address of an affiliation
domain and join its groups.

## Images and Versions

The API, queue consumer, documentation and artifact uploader images are pulled from
`<DOCKER_NAMESPACE>/kleinkram:<service>-<KLEINKRAM_VERSION>`, by default from `rslethz` on Docker Hub. Every release
publishes them with its version, such as `rslethz/kleinkram:api-server-0.69.1`.

The web app is built on the host from the checked-out repository, because the browser bundle contains `BACKEND_URL`
and `S3_ENDPOINT`. Check out the release tag that matches `KLEINKRAM_VERSION`, so the web app and the API come from the
same version.

## Setup

```bash
git clone https://github.com/leggedrobotics/kleinkram.git
cd kleinkram
git checkout v<KLEINKRAM_VERSION>                    # the release set in .env
cd self-hosting

cp .env.example .env                                 # fill in the addresses and secrets
cp access_config.example.json access_config.json     # affiliation groups, see below
stat -c '%g' /var/run/docker.sock                    # put this into DOCKER_GID in .env

docker compose --profile migrate run --rm migrate    # create the database schema
docker compose up -d --build
```

Then sign in to the web app with the account that should administer the instance, and claim the administrator role
with the CLI (see [CLI Setup](../usage/python/setup.md)). Only the first user can claim it:

```bash
klein login kleinkram.example.org
klein claim
```

`.env.example` lists every setting the stack needs; replace each `example.org` address and each `CHANGE-ME` value.
Generate the secrets with `openssl rand -hex 32`. The API refuses to start while `JWT_SECRET`, `DB_PASSWORD` or
`S3_SECRET_KEY` holds a placeholder, or while `JWT_SECRET` is shorter than 32 characters. Changing `JWT_SECRET` later
signs every user out.
All variables are described in [Environment Variables](./environment-variables.md).

`access_config.json` maps email domains to access groups and decides whether users outside them may sign in; see
[Access Control](./access-control/base-concepts.md#restricting-sign-in-to-internal-users). For an organization on
Google Workspace, also set `google_hosted_domain` on its entry; see
[Google Workspace Accounts](./access-control/base-concepts.md#google-workspace-accounts).

The stack publishes its ports on `BIND_ADDRESS` (`127.0.0.1` by default), for the reverse proxy on the same host:

| Port (variable)                    | Service                       | Public URL setting       |
| :--------------------------------- | :---------------------------- | :----------------------- |
| `8003` (`FRONTEND_PORT`)           | Web app                       | `FRONTEND_URL`           |
| `3000` (`API_PORT`)                | API                           | `BACKEND_URL`            |
| `9000` (`S3_PORT`)                 | SeaweedFS S3 API              | `S3_ENDPOINT`            |
| `4000` (`DOCS_PORT`)               | Documentation                 | `DOCS_URL`               |
| `8004` (`ATTACHMENT_SANDBOX_PORT`) | Attachment sandbox (optional) | `ATTACHMENT_SANDBOX_URL` |
| `9050` (`GRAFANA_PORT`)            | Grafana (profile)             | -                        |

Uploads go from the browser and the CLI straight to the S3 API, so the reverse proxy must accept large request bodies
on the S3 host name.

`TRUST_PROXY=1` in `.env` tells the API that one reverse proxy forwards to it, so the list of sessions, the audit log and the rate
limits use the client's address instead of the proxy's (see
[Environment Variables](./environment-variables.md#server-configuration)). Change it if more proxies sit in front of
the API.

## Attachment Sandbox

HTML attachments in MCAP files, such as reports or maps a recording tool wrote, run their scripts in the web app. To
let them load libraries, styles and map tiles from the internet, serve them from a host of their own:

1. Give the port `ATTACHMENT_SANDBOX_PORT` (8004) a host name in the reverse proxy, with TLS. A domain other than the
   web app's is best, e.g. `kleinkram-usercontent.example.net` next to `kleinkram.example.org`: browsers then also run
   the attachments in a process of their own. A subdomain of the web app's domain works too.
2. Set `ATTACHMENT_SANDBOX_URL=https://<sandbox host>/attachment-sandbox.html` in `.env` and rebuild the web app.

The web container answers on that port only with `attachment-sandbox.html`. Keep the host free of cookies and of
anything else: an attachment shown there can read whatever the host's origin holds. The web app frames the page
without the right to use the host's origin, so an attachment can't reach Kleinkram, other attachments or the host's
storage. An attachment may contact any https server, and the browser of everyone who opens it does so.

Without `ATTACHMENT_SANDBOX_URL`, or when the sandbox host does not answer within 8 seconds, HTML attachments render
offline: their scripts run, but nothing outside the attachment loads, so a map that pulls Leaflet from a CDN stays
empty. **Load external resources** in the preview then lets that one page load scripts, styles, fonts and images over
https; requests from its scripts stay blocked. The web app renders these from `attachment-frame.html` on its own
origin, whose `Content-Security-Policy` header keeps the page sandboxed even when opened in a tab of its own; a reverse
proxy in front of the web app must pass that header through.

## Upgrading

1. Read the release notes of every version between the running and the new one. If one of them raises the PostgreSQL
   major version, follow [Upgrading PostgreSQL](#upgrading-postgresql) instead.
2. Check out the new tag and set `KLEINKRAM_VERSION` in `.env` to it.
3. Back up the database (see [Database Backups](./application-structure/infrastructure.md#database-backups)).
4. Apply the migrations of the new version and restart the stack:

```bash
docker compose --profile migrate run --rm migrate
docker compose up -d --build
```

The `migrate` service builds the backend from the checkout and runs the TypeORM migrations against the `database`
service. See [Migrations](./migrations/migrations.md) for what a migration does and how to check which are pending.

### Upgrading PostgreSQL

`docker-compose.yml` pins the major version of PostgreSQL (`postgres:19`). PostgreSQL cannot open a data directory
written by another major version, so a release that raises it needs a dump of the database and a restore into a new
volume. The release notes say when this is the case. With an old volume, the `database` container exits with an error
that names the data it found, and the stack does not start.

The image keeps its data in a subdirectory per major version (`/var/lib/postgresql/19/docker`), and the volume
`postgres_data` is mounted at `/var/lib/postgresql`. The images of PostgreSQL 17 and older mount it at
`/var/lib/postgresql/data`; the steps below move such a volume as well.

The commands run in `self-hosting/`. The volume is called `<project>_postgres_data`, where the project is the name of
the directory (`self-hosting`) unless you set `COMPOSE_PROJECT_NAME`; `docker volume ls` shows it.

1. With the old release still checked out, dump the database and stop the stack:

    ```bash
    docker compose up -d --wait database
    docker compose exec -T database sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > kleinkram.dump
    docker compose down
    ```

2. Copy the old volume aside, then remove it, so that the new release starts with an empty one:

    ```bash
    docker volume create kleinkram_postgres_old
    docker run --rm -v self-hosting_postgres_data:/from:ro -v kleinkram_postgres_old:/to alpine cp -a /from/. /to/
    docker volume rm self-hosting_postgres_data
    ```

3. Check out the new release and set `KLEINKRAM_VERSION` as in step 2 of [Upgrading](#upgrading), start the new database and restore the dump.
   `vacuumdb --analyze-only` collects the planner statistics, which a restore does not carry over:

    ```bash
    docker compose up -d --wait database
    docker compose exec -T database sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --exit-on-error --single-transaction' < kleinkram.dump
    docker compose exec database sh -c 'vacuumdb -U "$POSTGRES_USER" -d "$POSTGRES_DB" --analyze-only'
    ```

4. Apply the migrations and start the stack as in step 4 of [Upgrading](#upgrading), then check that projects, missions and
   files are listed as before.

If the restore or the new release fails, the old data is unchanged in `kleinkram_postgres_old`. To go back, check out
the old release and copy the data back into a new `postgres_data` volume:

```bash
docker compose down
docker volume rm self-hosting_postgres_data
docker compose create database
docker run --rm -v kleinkram_postgres_old:/from:ro -v self-hosting_postgres_data:/to alpine cp -a /from/. /to/
docker compose up -d
```

Once the new release runs as expected, remove the copy with `docker volume rm kleinkram_postgres_old` and keep
`kleinkram.dump` with your other backups. A backup job must run `pg_dump` of the new major version (see
[Database Backups](./application-structure/infrastructure.md#database-backups)).

## Storage

SeaweedFS keeps all uploaded files in `SEAWEEDFS_DATA`, a named volume by default; set it to a host directory to put
the data on a specific disk. It creates the buckets from `.env` on every start.

The `seaweedfs-vacuum` service compacts the SeaweedFS volumes once a night, so the space of deleted files is
reclaimed; see [Reclaiming Deleted Space](./application-structure/infrastructure.md#reclaiming-deleted-space-vacuum).

## Observability

```bash
docker compose --profile observability up -d
```

starts Prometheus, Tempo, Grafana and a PostgreSQL exporter with the configuration in `observability/`. Set
`OTEL_SDK_DISABLED=false` in `.env` with this profile, so the API and the queue consumer send their traces to Tempo.
To send them to a tracing backend shared with other instances instead, set `OTEL_EXPORTER_OTLP_ENDPOINT` and name the
instance in `OTEL_RESOURCE_ATTRIBUTES` (`deployment.environment.name=production`, see
[Environment Variables](./environment-variables.md#tracing)).
Grafana listens on `GRAFANA_PORT` with the user `admin` and `GRAFANA_ADMIN_PASSWORD`.

## Backups

The stack keeps its state in the Docker volumes `postgres_data`, `seaweedfs_data` (or `SEAWEEDFS_DATA`) and
`loki_data`. Kleinkram does not back up its own database; add a job as described in
[Database Backups](./application-structure/infrastructure.md#database-backups).

## Google Drive Import

Users can import files and folders from Google Drive only when `GOOGLE_DRIVE_IMPORT_ENABLED=true` is set in `.env`;
otherwise the upload dialog has no Google Drive tab and the API refuses imports with _403 Forbidden_. Restart the API
after changing it. With only the variable set, users can import single files shared with _Anyone with the link_.
Importing folders, and files shared only with the service account, also needs a Google service account: mount its key at
`GOOGLE_KEY_FILE` in the API, which checks for it, and in the queue consumer, which downloads the files, with a
`docker-compose.override.yml` (see [Customizing](#customizing)):

```yaml
services:
    api-server:
        volumes:
            - ./google-service-account.json:/config/google-service-account.json:ro
    queue-consumer:
        volumes:
            - ./google-service-account.json:/config/google-service-account.json:ro
```

The setting is read by the API only. Imports queued before it was turned off still run.

## Customizing

Put changes to the services into a `docker-compose.override.yml` next to `docker-compose.yml`; Docker Compose merges it
automatically. [Google Drive Import](#google-drive-import) shows one that mounts a key file.

## Building Your Own Images

`docker-bake.hcl` in the repository root builds all images. To publish them under your own Docker Hub namespace:

```bash
DOCKER_NAMESPACE=myorg CHANNEL=latest VERSION=<version> \
BACKEND_URL=https://api.kleinkram.example.org S3_ENDPOINT=https://s3.kleinkram.example.org \
docker buildx bake -f docker-bake.hcl --push
```

and set `DOCKER_NAMESPACE=myorg` in `.env`. In a fork, the `dev-build` and `production-build` workflows push to the
namespace in the repository variable `DOCKER_NAMESPACE`; see [Contributing](./contributing.md#release-workflow).
