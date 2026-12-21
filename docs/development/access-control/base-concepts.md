# Access Control - Basic Concepts

This page describes the basic concepts of the access control in the application.

## Principle of Group Based Access Control

The access control is based on groups. Each user can be a member of multiple groups. A group has no rights of its own:
each access a group is granted on a project or a mission has its own `AccessGroupRights`.

| AccessGroupRights | Value |
| ----------------- | ----- |
| READ              | 0     |
| CREATE            | 10    |
| WRITE             | 20    |
| DELETE            | 30    |

### Primary Group

Each user is member of at least one group, their primary group. This group is unique to each user and is created when
the user is created. Only the user itself is member of this group. No other user can be member of this group.

### Affiliation Groups

Affiliation groups are groups to which user are added automatically based on their mail domain.
These groups are configured per deployment in an `access_config.json`; it is not part of the Docker image.
The backend reads it from `ACCESS_CONFIG_PATH` and refuses to start if it is missing or invalid.
The deployment compose files mount the file from `ACCESS_CONFIG_FILE` (default: `./access_config.json` next to the
compose file). Local development and tests use `backend/access_config.dev.json`.

A user matches an entry if their email ends with `@<email>`; subdomains do not match. An entry with
`google_hosted_domain` also requires a Google account of that Workspace organization (see
[Google Workspace Accounts](#google-workspace-accounts)). On every start, the backend syncs the affiliation groups and
memberships of all users with the config: missing groups and memberships are
created, groups are renamed, and groups and memberships no longer covered by the config are removed. Each change is
logged by `AffiliationGroupService`.

A group that is no longer in the config is soft-deleted and its memberships are deleted. Its grants on projects and
missions stay, but give no access and are not listed: the access views, the project access list and the check that
every project keeps a group with delete rights skip grants of soft-deleted groups. If the group comes back into the
config, it is restored and its grants apply again.

#### Deleting Access Groups

`AccessModificationService.deleteAccessGroup` is the only code that deletes access groups. It deletes the group's
grants, checks that every affected project keeps a group with delete rights, writes a `DELETE_GROUP` audit event and
deletes the group, all in one transaction. The database backs this up:

| Table                              | On delete of the group                                               |
| ---------------------------------- | -------------------------------------------------------------------- |
| `project_access`, `mission_access` | `RESTRICT`: a group with grants cannot be deleted, not even with SQL |
| `group_membership`                 | `CASCADE`                                                            |
| `access_group_event`               | no foreign key: events keep the group's UUID and name (`groupName`)  |

To delete a group by hand, delete its grants first, and make sure each affected project keeps a group with delete
rights.

#### Example

```json
{
    "emails": [
        {
            "email": "leggedrobotics.com",
            "access_groups": ["00000000-0000-0000-0000-000000000000"]
        }
    ],
    "access_groups": [
        {
            "name": "Kleinkram Developers",
            "uuid": "00000000-0000-0000-0000-000000000000",
            "rights": 10
        }
    ]
}
```

`rights` is the default access the group gets on newly created projects. Changing it does not update existing projects.

Being a member of any affiliation group is also what lets a user create projects, access groups and
action templates (everything guarded by `@CanCreate()`, see `ProjectGuardService.canCreate`). The group's `rights` do not
matter here: members of a group with `"rights": 0` can still create projects. Users who are in no affiliation group
cannot create any of these, unless they are admins.

#### Google Workspace Accounts

A verified email address does not show that an organization manages the account. Anyone can create a personal Google
account with an existing company address such as `alice@roboticscorp.com`: Google verifies the address once with a code
and keeps reporting it as verified. When the company offboards Alice by suspending her Google Workspace user, that
personal account can still sign in to Kleinkram with the company address and would join the company's affiliation
groups again. [Google advises](https://developers.google.com/identity/openid-connect/reference#id_token-hd) against
identifying Workspace users by their email domain and points to the `hd` (hosted domain) claim instead, which only
accounts managed by a Google Workspace or Cloud Identity organization have.

For an organization on Google Workspace, set `google_hosted_domain` on its entry to the organization's primary domain:

```json
{
    "emails": [
        {
            "email": "roboticscorp.com",
            "google_hosted_domain": "roboticscorp.com",
            "access_groups": ["00000000-0000-0000-0000-000000000000"]
        }
    ]
}
```

Such an entry only matches a Google login whose `hd` equals the value (ignoring case) and whose email is on the entry's
domain. Personal Google accounts, Google accounts of other organizations, and GitHub logins never match it; entries
without the field match by email domain alone. The value is separate from `email` because `hd` is always the
organization's primary domain: users with addresses on a secondary domain of the organization (e.g.
`@roboticscorp.ch`) need an entry with `"email": "roboticscorp.ch"` and `"google_hosted_domain": "roboticscorp.com"`.

The API reads `hd` from the userinfo response it fetches from Google with the access token of the login, and stores it
on the account (`account.hostedDomain`, `null` for personal Google accounts and GitHub) on every login. The sync on
start-up, the sign-in check of `allow_external_users` and the session checks use the stored value, so they apply the
same rule as the login. Users who signed in before the field was set have no stored hosted domain and leave the groups
of such an entry at the next start until they sign in with Google again.

Suspending or deleting the Workspace user stops new Kleinkram logins through that entry. Kleinkram sessions that are
already running stay valid until they expire or are revoked, so offboarding should also sign out all of the user's
Kleinkram sessions with the admin endpoint `POST /users/{uuid}/sessions/revoke`, with `{"revokeApiKeys": true}` to
revoke the user's personal API keys in the same transaction.

The fake OAuth provider used in development and tests passes an `hd` field of its users on like Google does.

### How a Login is Bound to the Browser

Signing in with Google, GitHub or the fake OAuth provider ends at `/auth/<provider>/callback`, where the provider sends
the browser back with a one-time `code`. Following [RFC 6749, section 10.12](https://www.rfc-editor.org/rfc/rfc6749#section-10.12)
and [RFC 9700, section 4.7](https://www.rfc-editor.org/rfc/rfc9700#section-4.7), the API only accepts a callback in the
browser that started this login. Otherwise an attacker could get a code for their own account and make a victim's
browser open the callback with it, which would sign the victim in to the attacker's account (login CSRF).

- **Start** (`/auth/<provider>`): the browser gets an `oauthlogin` cookie (`httpOnly`, `Secure`, `SameSite=Lax`, path
  `/auth`, 10 minutes). Redis keeps a one-time entry under a random `state`: the hash of that cookie, the PKCE code
  verifier and where the login ends. The provider only sees the `state` and the PKCE challenge (`S256`).
- **Callback:** the entry is taken out of Redis, so each login finishes once, and only counts if the browser sends the
  matching `oauthlogin` cookie. The provider only hands out the account when it gets the PKCE verifier.
- A callback without a matching login (another browser, older than 10 minutes, or used before) is redirected to the
  login page of the frontend with the message "This login was not started in this browser or took too long".

The CLI asks for its end of the login (a local callback port, the page that shows the tokens, or a fake OAuth test
login) with `?state=cli-port-<port>`, `cli-no-redirect` or `cli-direct` when it starts the login; the API stores this
with the login and does not take it from the callback. Logins started in two tabs at the same time share the cookie and
each keep their own `state`.

### Login Email

`selectLoginEmail` in `backend/src/services/auth.service.ts` picks the email of a login from the addresses the provider
reports. Only addresses the provider marks as verified are considered: GitHub reports all addresses of the account with
their `primary` and `verified` flags (`GET /user/emails`), Google reports one address with `email_verified`. The primary
verified address wins, otherwise the first verified one. Without a verified address the login is refused.

On a first login, the selected email links the login to an existing user with that email and no linked account, or
becomes the email of a new user, and is matched against `emails` for the affiliation groups. Every later login syncs
the user's affiliation memberships with the stored email and the hosted domain of that login, as the sync on every start
does: the user joins the groups whose entries match and leaves the other affiliation groups of the config.

The email stored for a user does not follow the provider, and the affiliation sync on every start reads it. A login of
an existing user is therefore refused unless the provider still reports the stored email (case-insensitive) as
verified, even if another verified address of the account would be selected.

Only admins change a stored email, with `PUT /users/:uuid/email` (`UserEmailService`). The column is `update: false`
in `UserEntity`, so no other `save` can change it. The service refuses an admin's own email and checks that no other user has the
address (case-insensitive), re-syncs the user's affiliation memberships with
`AffiliationGroupService.syncUserAffiliationGroups` in the same transaction, writes a `USER_EMAIL_CHANGED` system event
and revokes every session and every personal API key of the user, all in one transaction. Admins see the member emails in `GET /access-groups`,
which the dialog uses for the current address and the group preview.

The change locks the user row. A login reads the stored email with a share lock while it checks it and syncs the
groups, so a login running during a change waits for it and then checks the new address. After creating the session,
the login reads the stored email again (`SessionService.confirmLoginEmail`) and ends the session if it changed.

#### OpenID Connect Accounts

Logins through the OpenID Connect provider (see [Self-Hosting](../self-hosting.md#sign-in-with-openid-connect)) count
the `email` from the provider's userinfo response, and only if its `email_verified` claim is `true` (or missing, with
`OIDC_ASSUME_EMAIL_VERIFIED=true`). Entries with `google_hosted_domain` never match them; give the provider's users an
entry without the field.

### Restricting Sign-In to Internal Users

By default anyone with an account at one of the configured login providers can sign in; users whose email matches no entry in `emails` get an
account without affiliation groups ("external" users). A deployment that should only be open to its own organization
sets `allow_external_users` to `false`:

```json
{
    "allow_external_users": false,
    "emails": [
        {
            "email": "roboticscorp.com",
            "access_groups": ["00000000-0000-0000-0000-000000000000"]
        }
    ],
    "access_groups": [
        {
            "name": "RoboticsCorp",
            "uuid": "00000000-0000-0000-0000-000000000000",
            "rights": 10
        }
    ]
}
```

The option is optional and defaults to `true` (no restriction). With `false`, `emails` must not be empty, and:

- **Sign-up:** a new account is only created for a **verified** email address on one of the domains in `emails`. GitHub
  accounts are checked against all their verified addresses (the primary one is preferred), so a user whose primary
  address is private but who verified a work address on GitHub can sign in; the work address becomes the account's
  email. Google accounts are checked against their email address, which must be verified
  (`email_verified`). OpenID Connect accounts are checked the same way, see
  [OpenID Connect Accounts](#openid-connect-accounts).
- **Entries with `google_hosted_domain`** only admit Google logins of that Workspace organization, see
  [Google Workspace Accounts](#google-workspace-accounts). A personal Google account with a company address is refused
  if all entries of its domain require a hosted domain.
- **Login of an existing user:** the email stored for the user must be on an allowed domain, and the provider must still
  report it as verified. A user who removed the work address from their GitHub account can no
  longer sign in.
- **Running sessions:** refreshing a session and every request with an access token check the stored email (and the
  stored hosted domain of the last Google login) again, so
  after the backend restarts with the restriction, sessions of external users end at once (the API answers `401`).
- **Personal API keys:** every request with a personal key checks the stored email of its owner the same way
  (`UserService.findUserByAPIKey`), so the key stops working when its owner no longer qualifies.
- **Admins are not exempt.** An admin with an external email is locked out like any other user; add their domain or
  give the role to an internal user before switching the restriction on.

A refused login is redirected to the login page of the frontend, which shows the reason. The fake OAuth provider used in
development and tests counts its email as verified. API keys of actions are not affected.

## How Access is Checked?

Below is the default check for access rights. For the case of authentication using Api Keys, as used in actions, a
different flow is used.

```mermaid
graph TD
    A["AccessCheck(user, right, mission | project)"] --> B{"check if user\nis a global admin"}
    B -->|Yes| C[Access Granted]
    B -->|No| E{"is there a group\n(user, right, project)"}
    E -->|Yes| C[Access Granted]
    E -->|No| G{"is mission"}
    G -->|No| F[Access Denied]
    G -->|Yes| H{"is there a group\n(user, right, mission)"}
    H -->|Yes| C[Access Granted]
    H -->|No| F
```
