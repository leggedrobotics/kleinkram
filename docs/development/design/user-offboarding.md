# User offboarding (design)

Design proposal for [#2601](https://github.com/leggedrobotics/kleinkram/issues/2601): an admin disables a user who
leaves. Their access ends at once, and the data they created stays. The page covers what a user can still reach after
an admin "removes" them, how other tools solve this, the proposed model, mockups of the screens, and an implementation
plan.

## Goals

- **One action cuts all access within seconds.** That covers web and CLI sessions, personal API keys, download links,
  running actions, triggers and signing in again.
- **No data is lost.** Files, missions, projects, metadata, action history and audit entries stay, with the departed
  user as their creator.
- **Things that run keep running** when the admin wants them to: triggers and action templates get a new owner.
- **Reversible.** An admin can enable the user again, for example after a mistake or when someone returns.
- **Auditable.** Who disabled whom, when and why is recorded.

Not in scope here: deleting or anonymizing an account ([#2023](https://github.com/leggedrobotics/kleinkram/issues/2023))
and deprovisioning driven by an identity provider (see [Later extensions](#later-extensions)).

## Current state

### How users authenticate

| Credential                           | Where                                                                                                                                                                                                | Lifetime                                                                                          | Checked per request                                                                                                              |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| OAuth login (Google, GitHub)         | `backend/src/services/auth.service.ts`: `signInExistingUser` :300, `createNewUser` :416                                                                                                              | —                                                                                                 | Domain allowlist only (`allow_external_users: false`)                                                                            |
| Web and CLI session (`user_session`) | `backend/src/services/session.service.ts`; access JWT validated in `backend/src/endpoints/auth/jwt.strategy.ts:41`                                                                                   | access token 30 min; web 7 d idle / 30 d total, CLI 30 d idle / 90 d total                        | Yes: `findActiveForAccessToken` (`session.service.ts:497`) reads the session row, so a revoked session fails on its next request |
| Refresh token                        | `session.service.ts` `refresh` :308, rotation with reuse detection                                                                                                                                   | as the session                                                                                    | Calls `userMaySignIn` (:190), which checks the domain allowlist only                                                             |
| CLI device flow                      | `backend/src/services/device-authorization.service.ts`; `createForApproval` (`session.service.ts:245`)                                                                                               | 10 min                                                                                            | Rejects approvals older than `user.sessionsRevokedAt`                                                                            |
| Personal API key (`kkp_`)            | `packages/backend-common/src/entities/auth/api-key.entity.ts`; lookup in `backend/src/services/user.service.ts:488`                                                                                  | up to 365 d                                                                                       | Expiry and domain allowlist (`mayStillSignIn`), not user status                                                                  |
| Action key (`kka_`)                  | issued in `queueConsumer/src/actions/services/action-manager.service.ts:289` as `action.creator`                                                                                                     | until the run ends, or max runtime + 1 h (`backend/src/endpoints/auth/action-key-validity.ts:11`) | Carries its own mission grant (`backend/src/endpoints/auth/guards/project.guards.ts:40`)                                         |
| Trigger                              | webhook `backend/src/endpoints/trigger/hook.controller.ts:30`, time, file, corrupted-file and action-completed triggers in `queueConsumer/src/trigger-processor/trigger-queue-processor.provider.ts` | until deleted                                                                                     | Runs as `trigger.creator`; rights re-checked through the creator's access                                                        |
| Download link                        | `backend/src/services/download-link.service.ts` (`LINK_LIFETIME_DAYS = 7` at :36)                                                                                                                    | 7 d, each use redirects to a 1 h URL                                                              | Revocable per link; not tied to the creator's status                                                                             |
| Presigned S3 URL                     | `backend/src/services/file-storage.service.ts:133`, mission and artifact downloads, Foxglove (`backend/src/services/foxglove.service.ts`)                                                            | 4 h, or 7 d with `expires=false`                                                                  | No, signed with the static S3 key                                                                                                |
| STS upload credentials               | `packages/backend-common/src/modules/storage/storage-auth.service.ts:68`                                                                                                                             | 4 h                                                                                               | No                                                                                                                               |

The `UserEntity` (`packages/backend-common/src/entities/user/user.entity.ts`) has `role` (USER or ADMIN), `hidden`
(left out of search) and `sessionsRevokedAt`. It has no disabled state.

### What an admin can do

- **Sign out all logins:** `POST users/:uuid/sessions/revoke` with optional `revokeApiKeys`
  (`backend/src/endpoints/user/user.controller.ts:277`, `backend/src/services/user-sign-out.service.ts:36`). Revokes
  every session in one transaction and writes a `SESSIONS_REVOKED` auth event. In the UI it is "Sign out all logins" in
  the row menu of Access control → Users (`frontend/src/pages/access-groups-page.vue:431`); the tab lists primary groups through `GET access-groups?type=PRIMARY`.
- **Change email:** `PUT users/:uuid/email` (`user.controller.ts:299`). It also revokes sessions and keys.
- **Remove memberships:** the access group endpoints in `backend/src/endpoints/access/access.controller.ts`.
- **Demote:** `POST users/demote`. The last admin is protected.

There is no endpoint to disable or delete a user. A hard delete is also blocked by the data model: project, mission,
file, action and trigger all have a NOT NULL `creator` foreign key with `NO ACTION` on delete (on action templates it is
nullable).

### How a removed user still gets in

Say an admin signs a user out with "revoke API keys" ticked and removes them from every custom group. The user can
still get access in these ways:

1. **Sign in again.** Neither `signInExistingUser` nor `SessionService.create` checks a status, so the next Google or
   GitHub login creates a fresh session. Only `allow_external_users: false` together with an email outside the allowed
   domains stops it, and so does disabling the account in the identity provider.
2. **Affiliation groups come back.** Membership is re-added on login (`auth.service.ts:357`) and for every user on each
   backend start (`packages/backend-common/src/services/affiliation-group.service.ts:72`). The personal (primary) group
   is never removed.
3. **New API keys** created in that new session.
4. **API keys that were not revoked**, if the admin left the checkbox unticked. They last up to 365 days, with whatever
   rights the remaining memberships give.
5. **Admin role.** It is not touched by sign-out. A departed admin who signs in again has full access.
6. **Running actions.** Their action key has its own mission grant until the run ends, or for max runtime + 1 h.
   Queued actions start later as their creator.
7. **Triggers** keep firing as their creator while the creator keeps any access, through an affiliation group, the
   primary group or the admin role. A webhook needs only the trigger UUID.
8. **Download links** they created keep working for up to 7 days, for anyone who has the link.
9. **Presigned URLs** already handed out: up to 7 days for `GET files/:uuid/download?expires=false`, 4 h for mission
   and artifact downloads, 1 h after a download-link or Foxglove redirect.
10. **Foxglove links** resolve for 4 h. `resolveRedirectUrl` checks the HMAC, not the user.
11. **STS upload credentials** already issued can write their object for up to 4 h.
12. **Groups they edit** lose their last editor when they leave. Edit rights come from a membership with
    `canEditGroup` (`backend/src/endpoints/auth/auth-guard.service.ts:44`), so a group whose only editor is removed has
    nobody left to maintain it.
13. **Admin claim.** `POST users/admin/claim` (`user.controller.ts:61`) lets any signed-in user become admin when there
    is no admin. Disabling admins must not make that path reachable.

Sessions themselves are not a gap: every request checks the session row, so a revoked session fails at once.

## How other tools do it

| Tool       | States                         | Sessions and tokens                                                                                                                                        | Data and ownership                                                             | Identity provider                                                                      |
| ---------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| GitLab     | Block, deactivate, ban; delete | Blocked and banned users cannot sign in, use Git or the API. Deactivated users can sign in, which reactivates them.                                        | Projects, groups and history stay. Ban hides their content.                    | Dormant users are deactivated automatically after 90 days or more; LDAP sync can block |
| GitHub org | Remove member                  | Access to org resources ends; SAML-only orgs can let them back in via SSO                                                                                  | Access and settings kept for 3 months for reinstatement                        | SAML SSO and SCIM: unassigning in the IdP removes them                                 |
| Grafana    | Disable, delete                | Disable prevents sign-in. Force logout is a separate action under Sessions                                                                                 | Kept                                                                           | Synced by LDAP or OAuth role mapping                                                   |
| Sentry     | Remove member                  | —                                                                                                                                                          | Member record deleted                                                          | SCIM `active=false` deletes the member                                                 |
| Linear     | Suspend                        | Access ends at once. Sessions end on verified domains. API keys are rejected but kept, and work again after unsuspend. OAuth apps must be authorized again | Issues and history stay; the user stays visible "for historical purposes"      | SCIM suspend works the same as suspending in Linear                                    |
| Notion     | Remove member                  | —                                                                                                                                                          | Private pages can be transferred to another member within 30 days (Enterprise) | SCIM delete; the webhook carries the user ID                                           |
| Slack      | Deactivate                     | —                                                                                                                                                          | Messages and files stay                                                        | SCIM `active=false` or DELETE deactivates                                              |

What they agree on:

- **Disable, not delete.** Every tool has a reversible state that keeps the account and its data. Deletion is separate
  and rare.
- **Disabled means rejected everywhere.** Sign-in, API and Git are all refused (GitLab block, Linear suspend). Grafana
  makes force logout a separate step. That is the gap Kleinkram has today, and it should not be copied.
- **Tokens are rejected; whether they are deleted varies.** Linear keeps API keys and rejects them while suspended.
  GitLab blocks API access. For Kleinkram, revoking is simpler and fits an employer: keys of a person who left should
  not come back to life on reactivation.
- **Ownership transfer covers only what has no other owner.** Notion moves private pages, and Amplitude moves content
  edit rights. Shared content stays where it is.
- **Identity-provider driven deprovisioning** (SCIM `active=false`) maps onto the same disable state, so building
  disable first is the right order.

Sources: [GitLab: moderate users](https://docs.gitlab.com/administration/moderate_users),
[GitHub: reinstating a former member](https://docs.github.com/en/organizations/managing-membership-in-your-organization/reinstating-a-former-member-of-your-organization),
[Grafana: server user management](https://grafana.com/docs/grafana/latest/administration/user-management/server-user-management/),
[Sentry: SCIM API](https://docs.sentry.io/api/scim/update-an-organization-members-attributes),
[Linear: members and roles](https://linear.app/docs/members-roles), [Linear: SCIM](https://linear.app/docs/scim),
[Notion: transfer content from a deprovisioned user](https://www.notion.com/help/transfer-content-deprovisioned-user),
[Slack: SCIM API](https://docs.slack.dev/reference/scim-api/).

## Proposed model

### A disabled state on the user

Add three columns to `user`:

| Column           | Type                                    | Meaning                                     |
| ---------------- | --------------------------------------- | ------------------------------------------- |
| `disabledAt`     | `timestamptz`, nullable                 | Set while the user is disabled              |
| `disabledByUuid` | `uuid`, nullable, FK `user`, `SET NULL` | The admin who disabled them                 |
| `disabledReason` | `varchar(500)`, nullable                | Free text from the admin, for the audit log |

A user is disabled while `disabledAt IS NOT NULL`. A timestamp says when it happened and leaves room for a planned
end date later.

### Disabling

`POST /users/:uuid/disable` does the following in one transaction, extending `UserSignOutService`:

1. Lock the user row, set `disabledAt`, `disabledByUuid` and `disabledReason`.
2. Revoke all sessions (`SessionService.revokeAllOfUser`, which also sets `sessionsRevokedAt`) and all personal API
   keys (`UserSignOutService.revokePersonalApiKeys`).
3. Revoke the user's open download links.
4. Apply the ownership transfers chosen in the dialog (see [Ownership](#ownership)).
5. Write a `USER_DISABLED` system event with the reason, the counts and the transfers, and a `SESSIONS_REVOKED` auth
   event as today.

After the commit, the queue consumer cancels the user's running and queued actions with the reason "creator disabled".
The action-key check below makes this safe even if the cancel is late.

Rules:

- **Admins only.** An admin cannot disable themselves.
- **Last active admin.** Disabling the last active admin is refused, like demoting the last admin. Disabled admins
  keep their role but do not count as admins: not for the last-admin rule, and not for `admin/claim`, which stays
  closed while any admin row exists.
- **Typed confirmation.** The request carries the user's email, typed by the admin, so a stale dialog cannot disable
  the wrong user.

### Enforcement: where a disabled user is rejected

A credential that resolves to a disabled user is rejected with `401` and `{ "code": "user_disabled" }`. Most of these
places already share one check: `SessionService.userMaySignIn` (refresh) and `UserService.mayStillSignIn` (API keys)
both decide "may this user still sign in?". Extending them covers refresh and keys.

| Path                         | Change                                                                                                                                          |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| OAuth sign-in                | `signInExistingUser` and the email-match branch of `createNewUser` throw an auth-flow error `user_disabled`; the login page shows it            |
| Session create and refresh   | `SessionService.create` refuses; `userMaySignIn` returns false for disabled users                                                               |
| Every request with a session | `findActiveForAccessToken` adds `user.disabledAt IS NULL` to its existing join (defense in depth; sessions are revoked anyway)                  |
| CLI device flow              | Approval and poll refuse disabled users                                                                                                         |
| Personal API keys            | `mayStillSignIn` returns false for disabled owners (keys are revoked anyway)                                                                    |
| Action keys                  | `action-key-validity.ts` rejects keys whose action creator is disabled; `action-manager.service.ts` does not start actions of disabled creators |
| Triggers                     | Dispatch skips triggers whose creator is disabled and records why; the webhook answers like an unknown trigger                                  |
| Download links, Foxglove     | Resolution refuses links whose creator or user is disabled                                                                                      |
| Affiliation sync             | `syncAccessGroups` and the login sync skip disabled users                                                                                       |
| User pickers                 | Search, "add member" and owner pickers leave disabled users out; member lists show them with a "Disabled" chip                                  |

Already issued presigned URLs (up to 7 days) and STS credentials (up to 4 hours) cannot be recalled. The disable
dialog says so. Lowering `expires=false` from 7 days is a separate decision: the frontend uses it for downloads that
are meant to last, and download links cover sharing.

### Memberships

Memberships are kept but have no effect: a disabled user has no credential that resolves, and things that run as them
are stopped by the checks above. Enabling the user again restores their access without rebuilding group
memberships by hand. Group member lists show the user with a "Disabled" chip, so group owners can remove them
if they want.

### Ownership

`creator` on projects, missions, files and actions is attribution. Access to them goes through groups, so it stays and
is not transferred.

The disable dialog offers a transfer only for things that act or govern on their own:

| Item                      | Why                                                                 | Transfer                                                                            |
| ------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Triggers                  | Run as their creator                                                | Set `creator` to the new owner; the webhook URL stays. Or keep it: it stops running |
| Personal action templates | Owned by the user's primary group, so nobody else can maintain them | Move `ownerGroup` to the new owner's primary group                                  |
| Groups they alone edit    | Nobody else can edit the group                                      | Make the new owner a member with `canEditGroup`                                     |
| Projects they alone own   | Only their primary group has `DELETE` on the project                | Give the new owner's primary group `DELETE` on the project                          |

Templates owned by a custom group or a project need no transfer. Every row defaults to the acting admin, and there is
one "Transfer all to" picker.

### Enabling again

`POST /users/:uuid/enable` clears the three columns and writes `USER_ENABLED`. Memberships take effect again, and
triggers that stayed with the user run again. Sessions, API keys and download links that were revoked stay revoked:
the person signs in and creates new keys.

### Error contract for clients

- **API:** `401 { "statusCode": 401, "code": "user_disabled", "message": "Your account is disabled." }`.
- **Web:** the axios interceptor (`frontend/src/api/axios.ts`) does not try to refresh on `user_disabled`. It sends
  the user to `/login?error_state=user_disabled`.
- **CLI:** `NotAuthenticated` (`cli/kleinkram/errors.py`) carries the server's message and code. `klein` prints
  "Account disabled" or "API key revoked" instead of "Please login using `klein login`" and exits with the
  not-authenticated exit code.

## Screens

The mockups follow the frontend's style: Carbon colors from `frontend/src/css/quasar.variables.sass`, Inter, and
`base-dialog` sizes. The HTML sources are next to this page in `docs/development/design/user-offboarding/`.

### Admin user list

Access control → Users gets a status filter (Active, Disabled, All), using the segmented control of the Groups tab.
"Disable user" goes into the existing row menu, below a separator, next to "Sign out all logins". Disabled users stay
listed, greyed out, with when and by whom.

![Users tab with status filter and the row menu of an active user](./user-offboarding/1-admin-user-list-a.png)

![Disabled filter with the row menu of a disabled user](./user-offboarding/1-admin-user-list-b.png)

### Admin user detail

A new admin page `/access-control/users/:uuid`, laid out like the own profile page. Its overview answers "what would
disabling this person touch?". The Sessions and API keys tabs reuse `user-profile-sessions.vue` and
`user-profile-personal-keys.vue` with revoke actions.

![User detail, overview](./user-offboarding/2-user-detail-a.png)

![User detail, sessions and API keys](./user-offboarding/2-user-detail-b.png)

### Disable flow

One `lg` dialog with three steps. Step 2 appears only when there is something to transfer.

![Step 1: review what ends and what is kept](./user-offboarding/3-disable-flow-a.png)

![Step 2: transfer ownership](./user-offboarding/3-disable-flow-b.png)

![Step 3: reason and typed confirmation](./user-offboarding/3-disable-flow-c.png)

![Result on the user page](./user-offboarding/3-disable-flow-d.png)

### What a disabled user sees

![Login page after the account was disabled](./user-offboarding/4-disabled-user-experience-a.png)

![CLI messages for a disabled account, a revoked API key and a cancelled action](./user-offboarding/4-disabled-user-experience-b.png)

![Enable user dialog](./user-offboarding/4-disabled-user-experience-c.png)

### References

Patterns from [Mobbin](https://mobbin.com) that the screens follow:

| Pattern                        | References                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| User list with a status filter | [Dropbox admin console](https://mobbin.com/screens/9af320af-78c1-4796-bee5-efc08f08c933) (Active, Suspended, Removed), [Loom](https://mobbin.com/screens/ddae1344-9669-4951-8624-a8d92335aef3) (Deactivated filter), [Mercury](https://mobbin.com/screens/d620d481-387a-4cbc-b0a8-67463a5ecf73), [Miro](https://mobbin.com/screens/faace447-f5cd-4c6e-96db-c1f5a953e179) |
| Deactivate confirmation        | [Tines](https://mobbin.com/screens/a0028b5d-44e3-4f4b-ac80-d97b62ae8c0d) ("deactivated and signed out immediately"), [Bonsai](https://mobbin.com/screens/786a10da-e76d-41ce-8a5d-652e5f5f5c4d) ("data will be conserved", "reactivate at any time"), [Zoho CRM](https://mobbin.com/screens/072d6a70-598d-4195-97ed-c6c8b84d4be6) (toast)                                 |
| Sessions with revoke           | [GitLab](https://mobbin.com/screens/38670cce-dc00-46bb-ad31-f080206dd25d), [Homerun](https://mobbin.com/screens/93769fc7-b019-48c6-b8b2-e0d65578c3d6) ("Log out everywhere else"), [Cloudflare](https://mobbin.com/screens/3dd1919f-1f08-4a41-a36b-79ce7ed144ba)                                                                                                         |
| Ownership transfer on removal  | [Amplitude](https://mobbin.com/screens/77e94009-70cb-463f-8bda-7dc3a4f4969f) ("Remove and transfer"), [Gamma](https://mobbin.com/screens/32c6c3a8-a39b-4592-a220-94aff9e7b119) (what stays, what is archived), [Maze](https://mobbin.com/screens/2c0bad91-7796-492a-b479-d4eea6f3382f)                                                                                   |
| Admin user detail              | [WorkOS](https://mobbin.com/screens/0623ee8c-a8b7-45fc-801d-e00c24663afc) (details, sessions, memberships, danger zone), [1Password](https://mobbin.com/screens/234af4ed-2432-4964-8331-5cbb686fff4f) (groups, vaults, devices, activity)                                                                                                                                |
| Message to the disabled user   | [Contra](https://mobbin.com/screens/38595c60-ebfb-420a-be58-c569b07c3a7f) ("Your account has been deactivated")                                                                                                                                                                                                                                                          |

## Implementation plan

### Backend

- **Entity and migration:** the three columns on `UserEntity`, a migration from `pnpm run migration:generate:clean`,
  and `disabledAt`, `disabledBy` and `disabledReason` on the user DTOs that admins see.
- **Events:** `USER_DISABLED` and `USER_ENABLED` in `SystemEventType`; an auth event for a rejected sign-in of a
  disabled user.
- **Endpoints**, all admin only:
    - `GET access-groups?type=PRIMARY&status=active|disabled|all`, extending the query the Users tab already uses.
    - `GET users/:uuid/offboarding`: the counts and the transferable items for the dialog.
    - `POST users/:uuid/disable` with `{ email, reason?, transfers: [{ kind, uuid, toUserUuid | null }] }`.
    - `POST users/:uuid/enable`.
- **Service:** `UserOffboardingService` next to `UserSignOutService`. It reuses `revokeAllOfUser`,
  `revokePersonalApiKeys` and the download-link revocation.
- **Enforcement:** the paths in the [enforcement table](#enforcement-where-a-disabled-user-is-rejected).
- **Queue consumer:** cancel running and queued actions of the user, skip their triggers, and refuse to issue action
  keys for disabled creators.

### Frontend

- **Users tab:** status filter and the new row menu items in `access-groups-page.vue`.
- **Dialogs:** `disable-user-dialog.vue` (`lg`, three steps, `crumb-stepper`) and `enable-user-dialog.vue` (`sm`),
  following `sign-out-user-dialog.vue`.
- **Admin user page:** a new route and page, reusing the `components/user-profile/` components.
- **Disabled chip:** in group member lists, and disabled users left out of pickers.
- **Login:** the `user_disabled` error on `login-page.vue`, and the interceptor change in `api/axios.ts`.

### CLI

- `NotAuthenticated` keeps the server's message. A new `AccountDisabled` error gets its own title in `display_error`.
- `docs/usage/python/cli.md` describes the messages.

### Tests

- **Backend** (`backend/tests/users/user-offboarding.test.ts`):
    - A disabled user is rejected on OAuth sign-in (fake-oauth), refresh, an existing session, API key, device flow and
      download link.
    - Enabling restores access through memberships.
    - The last active admin cannot be disabled, and admins cannot disable themselves.
    - Transfers move the trigger creator and the template owner group, add the group editor and grant the project.
    - Audit events are written.
- **Queue consumer:** a running action of a disabled creator is cancelled, no action key is issued, and triggers are
  skipped.
- **Frontend unit:** the disable dialog's step logic and the transfer defaults.
- **CLI:** `pytest` for the `user_disabled` and revoked-key messages.

### Docs

- `docs/usage/access-control/`: a section on disabling users, for admins.
- `docs/development/application-structure/database-schema.md`: the new columns.
- Release notes: the residual windows of presigned URLs and STS credentials, for operators.

### Effort

| Phase                 | Scope                                                                                                                                                                                                                                                                | Estimate        |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- |
| **January (minimal)** | Columns and migration; disable and enable endpoints; all enforcement points; action cancel and trigger skip; transfer of triggers, templates, groups and projects; Users tab filter and row menu; disable and enable dialogs; login and CLI messages; tests and docs | 9–11 dev days   |
| Later                 | Admin user detail page (sessions, keys, memberships, owned items, activity)                                                                                                                                                                                          | 3–4 days        |
| Later                 | Bulk disable from the Users tab selection                                                                                                                                                                                                                            | 1 day           |
| Later                 | Disable on a planned date (a `disableAt` column, applied by a cron job)                                                                                                                                                                                              | 1–2 days        |
| Later                 | SCIM 2.0 `/scim/v2/Users` with `active=false` mapped to disable                                                                                                                                                                                                      | 4–6 days        |
| Later                 | OIDC provider ([#2819](https://github.com/leggedrobotics/kleinkram/issues/2819)) with back-channel logout and a check of the IdP account on refresh                                                                                                                  | with #2819      |
| Later                 | Account deletion and anonymization ([#2023](https://github.com/leggedrobotics/kleinkram/issues/2023)), built on disable                                                                                                                                              | separate design |

For January, a team can live without the admin detail page: the disable dialog gets its counts from
`GET users/:uuid/offboarding`, and the Users tab is where admins already manage people.

### Later extensions

- **Identity provider as the source of truth.** With the OIDC provider of #2819, a company disables the person in its
  IdP. Kleinkram learns about it on the next refresh, or through SCIM or back-channel logout, and disables the user
  with the same code path. Until then, the Kleinkram admin action is required. A GitHub account with a company email
  keeps working otherwise.
- **Dormant users.** Like GitLab, an optional job could disable users without activity for N days. It would be off by
  default.

## Open questions

- **Keys on reactivation.** Should personal API keys come back on enable, as in Linear, instead of being revoked? The
  proposal revokes them, because a key left on a robot should not work again unnoticed.
- **Who may disable.** Should group owners be able to disable a user for their group only? The proposal keeps disable
  instance-wide and admin-only. Removing someone from a group already covers the group case.
- **Long-lived download URLs.** Should `expires=false` be capped below 7 days, for example at 24 hours?
