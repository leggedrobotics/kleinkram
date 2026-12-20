# Implementation

Users log in with Google or GitHub (OAuth); local development and the tests also have a fake OAuth provider
(`backend/src/endpoints/auth/*.strategy.ts`). Api keys are only used for actions.

## User Authentication

The user logs in with their OAuth provider, which validates the login, upon which the backend starts a login session
and issues a JWT access token as a cookie. The CLI gets its session through a device login (`klein login`). A device
login the user approved is refused when the CLI collects it if an admin ended the user's sessions after the approval
(sign out everywhere, email change).

Within the JWT is the user UUID and the session id. Upon each request, the backend checks the JWT, checks that the
session is still active (so a logout or a revoked session takes effect at once) and retrieves the user from the
database. A JWT without a session id is rejected, and only HS256 is accepted.

The backend derives one key per purpose from `JWT_SECRET` with HKDF-SHA256 (`backend/src/services/signing-keys.ts`):
`kleinkram:access-token` signs the JWT, `kleinkram:refresh-token` authenticates refresh tokens and
`kleinkram:foxglove-link` signs Foxglove links and `kleinkram:lichtblick-layouts` signs the tokens of the embedded
Lichtblick. A value signed for one purpose is never accepted for another.

A Lichtblick token (`POST /lichtblick/token`, for users who can read the mission) names the user, the mission and its
project, and is valid for 15 minutes. The routes under `/integrations/lichtblick/` accept only these tokens, as
`Authorization: Bearer`. On every request they check that the user can still read the mission; sharing, changing or
deleting a layout also needs `Write` rights on the project.
Using this User, using guards, each endpoint validates whether the user has the required rights to access the endpoint.

Common guards are:

- @LoggedIn() - Checks if the user is logged in
- @AdminOnly() - Checks if the user is an admin
- @UserOnly() - Checks if the user is a regular user and not an Api key
- @CanReadProject() - Checks if the user has read rights to the project
- ...

Endpoints that list data, like `GET /projects`, are often guarded by @UserOnly() and
handle the filtering of the data based on the user rights internally. They will only return the data the user has access to.
For this, the helpers in [`auth-helper.ts`](/development/access-control/addAccessConstraints) are used.

## Api Key Authentication

Api keys are currently only used for actions. An Api key grants access in the name of the user that created the key / action.
An Api key has a:

- User - Whom it represents
- Mission - For which it grants access
- Action - In which it is used
- Rights - The rights it grants

As an Api key inherits its rights from the user, on key creation, the rights it has are at maximum the rights of the user on the mission.
Api keys have no rights on projects, only on missions. Thus many listing operations like listing projects and missions are not allowed for Api keys (@UserOnly() guard).
A key only reaches its own mission: file listings are limited to it, and a single file (read, update, delete, upload
confirmation) is only accessible when it belongs to the key's mission, even if the user has access to other missions of
the same project.

In the middleware (`backend/src/routing/middlewares/api-key-resolver-middleware.service.ts`), before the JWT is checked & resolved, the Api key is checked. If an Api key is present,
the user is resolved to the user the key represents. Written into the request object is `req.user = {user: User, apiKey: ApiKey}`.

### Key Format and Storage

The helpers in `packages/backend-common/src/entities/auth/api-key.helpers.ts` issue and check keys:

- A key is a prefix (`kka_` for action keys, `kkp_` reserved for personal keys), 30 random base62 characters (about
  178 bits) and a 6-character base62 CRC32 of the random part. The queue consumer generates the key with
  `issueApiKey` and keeps the plaintext only in memory, to pass it to the container and mask it in the logs.
- The `apikey` table stores `keyDigest`, the SHA-256 of the key, and `displayHint` (`kka_…a1b2`). The partial unique
  index `unique_apikey_digest_active` on `keyDigest` serves the lookup. The keys are random, so a fast hash is enough
  and needs no salt or pepper; a per-row salt would rule out the indexed lookup.
- `findUserByAPIKey` first checks the format with `isWellFormedApiKey` (prefix and checksum), answering `401` without
  a query when it does not match, then looks the key up by its digest. The index compares digests, not keys, so the
  lookup needs no constant-time comparison.
- Keys issued before the prefix existed are UUIDs. Their digest is the SHA-256 of the lowercase UUID, which the
  migration `1798200000000` computed from the stored value, and `isWellFormedApiKey` still accepts them. They expire
  with their action.

Each guard is responsible for detecting whether an Api key is present and if so, whether the key grants the required rights.

Files or other entities that are created with an Api key have as the creator the user the key represents.

### Creator Rights

Creator rights lower the right an operation needs, never past the right it took to create the resource, held on its
mission now. `creatorRights` in `backend/src/services/file-guard.service.ts` caps the requested right at <Create/> for
the creator of a file; `canAccessFiles` applies it per mission, so a request mixing own and other files needs the
highest right any of them needs. Moving files skips it (`canMoveFiles`). Actions use the rights to launch their
template, triggers <Write/> (`backend/src/endpoints/auth/guards/action.guards.ts`).

### Api Key Lifetime

The queue consumer creates the key when it starts the action and revokes it (soft delete) when the run ends. Three
safeguards cover a worker that dies before it gets there:

- `findUserByAPIKey` (`backend/src/endpoints/auth/action-key-validity.ts`) rejects an action key with `401` if its
  action is missing or in a terminal state (`DONE`, `FAILED`, `UNPROCESSABLE`, `CANCELED`), or if the key is older
  than the action's runtime limit plus one hour. The hour covers the image pull, which happens before the runtime
  limit starts counting.
- On `SIGTERM`, the queue consumer revokes the keys of the actions it is running before it exits.
- At startup and on every janitor run (every 30 seconds), each queue consumer revokes all action keys whose action is
  missing or no longer running. Keys of actions that still run, on any worker, are left alone.

The queue consumer never writes the container environment, which holds the key, to its logs; values are masked as
`***`.
