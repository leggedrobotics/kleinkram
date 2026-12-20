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
- An OAuth app at Google or GitHub for sign-in (callback `https://<api host>/auth/google/callback` or
  `https://<api host>/auth/github/callback`).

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

1. Read the release notes of every version between the running and the new one.
2. Check out the new tag and set `KLEINKRAM_VERSION` in `.env` to it.
3. Back up the database (see [Database Backups](./application-structure/infrastructure.md#database-backups)).
4. Apply the migrations of the new version and restart the stack:

```bash
docker compose --profile migrate run --rm migrate
docker compose up -d --build
```

The `migrate` service builds the backend from the checkout and runs the TypeORM migrations against the `database`
service. See [Migrations](./migrations/migrations.md) for what a migration does and how to check which are pending.

## Storage

SeaweedFS keeps all uploaded files in `SEAWEEDFS_DATA`, a named volume by default; set it to a host directory to put
the data on a specific disk. It creates the buckets from `.env` on every start.

The `seaweedfs-vacuum` service compacts the SeaweedFS volumes once a night, so the space of deleted files is
reclaimed; see [Reclaiming Deleted Space](./application-structure/infrastructure.md#reclaiming-deleted-space-vacuum).

### AWS S3

Kleinkram can keep its files in AWS S3 instead of SeaweedFS. Browsers, the CLI and action containers upload straight to
the bucket with temporary credentials that can write only the one object of their upload.

1. Create the buckets named by `S3_DATA_BUCKET_NAME`, `S3_ARTIFACTS_BUCKET_NAME` and `S3_SCRIPTS_BUCKET_NAME` in one
   region.
2. Create an IAM user for Kleinkram with an access key. Allow it `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`,
   `s3:GetObjectTagging`, `s3:PutObjectTagging`, `s3:DeleteObjectTagging` and the multipart actions on the objects of
   the three buckets, `s3:ListBucket` on the buckets, and `sts:AssumeRole` on the role of the next step. With
   `s3:PutBucketCORS`, `s3:GetLifecycleConfiguration` and `s3:PutLifecycleConfiguration` on the data and artifacts
   buckets, Kleinkram sets their CORS rule and a rule that aborts incomplete multipart uploads on every start; without
   them, set both yourself.
3. Create an IAM role that the user may assume, allowed `s3:PutObject`, `s3:AbortMultipartUpload` and
   `s3:ListMultipartUploadParts` on the objects of the data and artifacts buckets. Kleinkram narrows each credential to
   one object. Set the role's maximum session duration to at least `S3_UPLOAD_CREDENTIALS_TTL_SECONDS` (4 hours by
   default).
4. Set in `.env`:

    ```bash
    STORAGE_BACKEND=s3
    S3_ENDPOINT=https://s3.eu-central-1.amazonaws.com
    S3_REGION=eu-central-1
    S3_ACCESS_KEY=<access key of the user>
    S3_SECRET_KEY=<secret key of the user>
    S3_STS_ROLE_ARN=arn:aws:iam::<account>:role/<role>
    ```

Keep the access key of an IAM user: AWS limits credentials requested with the credentials of another role (an ECS task
role, an EC2 instance profile) to 1 hour, so with those set `S3_UPLOAD_CREDENTIALS_TTL_SECONDS=3600`. Buckets encrypted
with a KMS key (SSE-KMS) also need `kms:GenerateDataKey` and `kms:Decrypt` on that key for the role.

On AWS S3, an upload writes the object of its file version directly, with credentials that can create it but never
overwrite it: clients send `If-None-Match: *`, so use a CLI of the same version as the server or newer. The upload
storage check is skipped. Downloads and previews from outside AWS are billed as data transfer out of S3. The compose file still starts SeaweedFS, which stays empty.

## Observability

```bash
docker compose --profile observability up -d
```

starts Prometheus, Tempo, Grafana and a PostgreSQL exporter with the configuration in `observability/`. Set
`OTEL_SDK_DISABLED=false` in `.env` with this profile, so the API and the queue consumer send their traces to Tempo.
Grafana listens on `GRAFANA_PORT` with the user `admin` and `GRAFANA_ADMIN_PASSWORD`.

## Backups

The stack keeps its state in the Docker volumes `postgres_data`, `seaweedfs_data` (or `SEAWEEDFS_DATA`) and
`loki_data`. Kleinkram does not back up its own database; add a job as described in
[Database Backups](./application-structure/infrastructure.md#database-backups).

## Customizing

Put changes to the services into a `docker-compose.override.yml` next to `docker-compose.yml`; Docker Compose merges it
automatically. For example, to import Google Drive folders with a Google service account, mount its key at
`GOOGLE_KEY_FILE` in the API, which checks for it, and in the queue consumer, which downloads the files:

```yaml
services:
    api-server:
        volumes:
            - ./google-service-account.json:/config/google-service-account.json:ro
    queue-consumer:
        volumes:
            - ./google-service-account.json:/config/google-service-account.json:ro
```

## Building Your Own Images

`docker-bake.hcl` in the repository root builds all images. To publish them under your own Docker Hub namespace:

```bash
DOCKER_NAMESPACE=myorg CHANNEL=latest VERSION=<version> \
BACKEND_URL=https://api.kleinkram.example.org S3_ENDPOINT=https://s3.kleinkram.example.org \
docker buildx bake -f docker-bake.hcl --push
```

and set `DOCKER_NAMESPACE=myorg` in `.env`. In a fork, the `dev-build` and `production-build` workflows push to the
namespace in the repository variable `DOCKER_NAMESPACE`; see [Contributing](./contributing.md#release-workflow).
