# Access Rights Management

## Access Rights

There are four possible access rights for any resource (e.g., a project, mission, file, ...):

| Right     | Value | Allows                                     |
| --------- | ----- | ------------------------------------------ |
| <Read/>   | `0`   | Viewing the content of a resource.         |
| <Create/> | `10`  | Creating new content within a resource.    |
| <Write/>  | `20`  | Changing or updating an existing resource. |
| <Delete/> | `30`  | Deleting / removing a resource.            |

The API, the CLI (e.g. `klein template create --access-rights`) and the SDK use the numeric values.

These above permission levels are hierarchically ordered and transitive, meaning a higher level (e.g., <Delete/>)
automatically includes the permissions of all lower levels (e.g., <Read/>).

## Base Concepts

Few resources are viewable to any authenticated user. In this documentation, they are marked as <Any/>.

For some resources the creator has more rights. These operations are marked with <Creator/>. The creator keeps
these rights only while they hold, on the mission, the right it took to create the resource: <Create/> for a file,
<Write/> for a trigger, and the rights to launch it for an action. Someone who was removed from a project, or whose
access group expired, has no more rights on what they created there than anyone else.

Access rights are granted on **projects**. A user's rights on a project apply to all its missions, files and actions.
Access cannot be granted on a single mission. To give someone access to one mission only, put it in a project of its own.

## Access Groups

An access group is a set of users managed. Access groups can be created and managed by users with the appropriate
permissions (see [Affiliation Groups](#affiliation-groups)).

Access Groups can be linked to projects with specific access rights. These rights are applied to all users
within the group. A single access group can be associated with multiple projects, and different access levels can be
assigned for each project. If a user belongs to multiple access groups with varying access levels, the highest level of
access is applied.

### Editing Access Groups

An access group is edited by its owners (<CanEdit/>). The creator of a group is its first owner. An owner can make other
members owners with **Promote to Owner** in the member list, or turn them back into members with **Demote to Member**.
A group always keeps at least one owner: the last one cannot be removed or demoted. Owners whose membership has expired
can no longer edit the group.

### Naming and Deleting Access Groups

Group names are unique: a new group can't take the name of another group, including the primary group of a user.

Deleting an access group also removes the access it gives to projects. Its members keep the access they
have through other groups. The delete dialog lists the affected projects and members and asks you to type the group
name to confirm. A group that is the only one with <Delete/> on a project can't be deleted: give another group
<Delete/> first.

The audit log of a deleted group is kept in the database, together with an entry that records who deleted it and
which access it had. It is no longer shown in the web interface.

## Affiliation Groups

Users may be added to an affiliation group based on their email domain, e.g. uses signing in with
an `@roboticscorp.com` email address are automatically added to the `RoboticsCorp` affiliation group. An affiliation
group can be treated as a normal group, it can be assigned to a project giving its members access rights to it.

On top of that, affiliation groups can be used to

- assign default access rights to its members (e.g. all members of the `RoboticsCorp` affiliation group get <Read/> on
  all new projects by default (unless explicitly changed))
- can restrict or allow global access rights (e.g. all users not part of the `RoboticsCorp` affiliation group are not
  allowed create new projects or creation of new access groups)

### Which Email Address Counts

Kleinkram only uses an email address that your login provider (GitHub, Google or your organization's single sign-on) has verified. That address decides
your affiliation groups and becomes the email of your Kleinkram account. If your GitHub account has several verified
addresses, the primary one is used; if the primary address is unverified, the first verified one is used instead. If
your provider reports no verified address at all, the sign-in is refused with the message _"Your login provider has not
verified any email address of your account"_: verify your email address with your login provider and sign in again.

The email of an existing account must stay verified with your provider as well, because it keeps deciding your
affiliation groups. If your provider no longer reports it as verified, for example after you removed it from your
GitHub account, the sign-in is refused: verify the address again or ask an admin to change the email of your account.

### Changing the Email of a User

Admins change the email of another user in **Access control → Users**: open the ⋯ menu of the user and choose
**Change email**. An admin's own email is changed by another admin. The dialog shows which affiliation groups the user leaves and joins with the new address. Saving the change

- moves the user into the affiliation groups of the new address and out of all others; for domains that require Google
  Workspace, the Google account of the user's last sign-in decides, and the dialog leaves those groups out,
- signs the user out of every browser and CLI login and revokes their [personal API keys](api-keys.md),
- records the old and the new address in the audit log on the System page.

The user signs in again with an account at a login provider (GitHub, Google or single sign-on) where the new address is
verified. On an instance restricted to internal users, the new address must be on one of the allowed domains.

### Organizations on Google Workspace

An instance can require that an affiliation domain signs in with Google accounts managed by the organization's Google
Workspace (`google_hosted_domain` in the access config, see
[Access Control](../../development/access-control/base-concepts.md#google-workspace-accounts)). Use this when your
organization runs Google Workspace and offboards people by suspending their Workspace account: a personal Google
account or a GitHub account with the same company address then gets no affiliation groups (and, on an instance
restricted to internal users, cannot sign in). Sign in with your work Google account to join these groups.

Kleinkram sessions and personal API keys that are already running stay valid until they expire or are revoked. When
someone leaves, an admin should sign them out: **Access control → Users**, ⋯ menu of the user, **Sign out all logins**,
with **Also revoke personal API keys** checked. This ends every browser and CLI session of the user (see
[Sessions](../python/setup.md#sessions)) and revokes their [personal API keys](api-keys.md).

### Instances Restricted to Internal Users

An instance can be limited to its own organization (`allow_external_users: false` in its access config, see
[Access Control](../../development/access-control/base-concepts.md#restricting-sign-in-to-internal-users)). On such an
instance, only users with a **verified** email address on one of the affiliation domains can sign in. Anyone else sees
the message _"This Kleinkram instance only accepts accounts with a verified email address of an allowed domain"_ on the
login page, and no account is created for them. This also applies to admins and to users who already have an account:
if their email is not (or no longer) on an allowed domain, they are signed out, their personal API keys stop working,
and they cannot sign in again.

When signing in with GitHub, any verified address of your GitHub account counts, so add and verify your work address on
GitHub if your primary address is a private one.

### System Page

Users who may create projects (admins and members of an affiliation group) get a _System_ tab in the top navigation.
The System page shows the storage usage, the action workers with their availability, and the running actions. Their
dashboard shows a one-line summary of it with a link to the page.

The _Storage_ section of the System page shows:

- **Disk**: the used and total disk space, and the share of inodes in use.
- **Last 30 days**: the size and number of the files uploaded in the last 30 days.
- **Full in** (admins only): an estimate of when the disk is full: its free space divided by the average upload rate
  of the last 90 days.
- **Files**: the total size and number of the stored files, and the projects they are in.
- **Growth**: the stored file data at the end of each of the last 12 months, and a projection of the next 3 months at
  the current rate.
- **By project**, **By file type** and **Largest missions**: where the stored file data comes from.
- **By uploader** (admins only): the stored file data per user who uploaded it, by name.

Apart from the Disk tile, these numbers add up the recorded sizes of the stored files; deleted files do not count. The
used disk space is higher, because it also contains the storage system's own overhead. The statistics only include the
projects and missions you can read; admins see everything. _Full in_ and _By uploader_ are shown to admins only.

Other users do not see the tab or the summary. The API answers `403 Forbidden` when they request the storage usage
(`GET /files/storage`), the storage insights (`GET /files/storage/insights`) or the list of workers (`GET /workers`).
Only admins may request the storage per uploader (`GET /files/storage/insights/uploaders`).

Admins see three more tabs on the System page, each marked _Admin_:

- **Settings**: the instance settings, such as the [Foxglove preview](../files/foxglove-preview.md), and a read-only
  view of the access group config the API read at start-up: its path, which email domains join which affiliation
  groups, the rights each affiliation group gets on new projects, and whether external users may sign in. To change
  the config, edit the file (`ACCESS_CONFIG_PATH`) and restart the API. _Show JSON_ and _Copy JSON_ give the file as
  the API read it.
- **Maintenance**: jobs that repair the database from the files in storage, such as recomputing file sizes or reading
  missing topics again. Jobs that read or rewrite many files ask for confirmation first.
- **Audit log**: one stream of the file events, the access group events, the
  [project and mission changes](../files/audit-log.md), the admin changes of the whole instance
  (changed settings, started maintenance jobs, changed user emails, created, renamed, regenerated and revoked API keys)
  and the sign-ins, newest first (see [Sign-ins in the audit log](#sign-ins-in-the-audit-log)). Under the actor, each
  entry shows how the request signed in, e.g. "via CLI sign-in" or "via personal API key “laptop”"; click a key to see
  only its entries. Filter it by area, event type, actor, time and the name of the file, group, mission or project, or
  the name or email of an account; _Load older entries_ pages back. While _Live_ is on and the list is scrolled to the
  top, new entries appear every 10 seconds. Clicking an entry's event type shows its details, with the IP address and
  user agent of the request behind it. _Export CSV_ saves the loaded entries, with all three.

The API equivalents are `GET /system/audit-log` and `GET /system/access-config`; only admins may call them.

### Sign-ins in the Audit Log

The _Sign-ins_ area of the audit log records:

| Event                           | When                                                                                                                                               |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SIGN_IN_SUCCEEDED`             | Someone signed in with Google, GitHub or a CLI login code. Marks the first sign-in of an account and a device the account has not used in 90 days. |
| `SIGN_IN_FAILED`                | Kleinkram or the provider refused a sign-in. The entry names the reason and the email (or provider account) the sign-in was for.                   |
| `SIGNED_OUT`                    | Someone signed out.                                                                                                                                |
| `SESSION_REVOKED`               | A user signed out one of their other sessions, or Kleinkram ended a session because its refresh token was used twice.                              |
| `SESSIONS_REVOKED`              | A user signed out all other sessions, or an admin signed a user out everywhere.                                                                    |
| `DEVICE_AUTHORIZATION_APPROVED` | A user approved a `klein login` code on the activation page.                                                                                       |
| `DEVICE_AUTHORIZATION_DENIED`   | A user denied a `klein login` code.                                                                                                                |

The reasons of a refused sign-in are `LOGIN_NOT_STARTED` (the sign-in was not started in this browser or took longer
than 10 minutes), `PROVIDER_DENIED` (canceled at the provider), `PROVIDER_ERROR`, `NO_EMAIL`, `EMAIL_NOT_VERIFIED`,
`DOMAIN_NOT_ALLOWED`, `STORED_EMAIL_NOT_VERIFIED`, `ACCOUNT_LINKED_ELSEWHERE` (the email belongs to an account that signs
in with another provider), `EMAIL_CHANGED_DURING_SIGN_IN` and `OTHER`.

The audit log only lists a refused sign-in when the provider named an account or an email. A refusal that names neither
(a callback this browser did not start, a sign-in canceled at the provider, a provider error before the account is
known) goes to the API log (`Refused anonymous … sign-in`, with reason and client address): anyone can cause these with
a single request, and they would crowd out the real entries.

Each entry also holds the client address and the
browser's user agent. Tokens, authorization codes and CLI login codes are never recorded. Token refreshes are not
recorded either; the last use of each session is shown under **Profile → Sessions**.

Every user sees the sign-ins of their own account from the last 30 days under **Profile → Sessions → Recent sign-ins**
(`GET /users/me/sign-ins`), including refused ones. Each entry shows the client address it came from, except an entry of
another user, such as an admin who signed the account out: that address stays in the audit log.

## Primary Group

Each user has a primary group. This group has the same name as the user and is automatically created when the user is
created. The primary group is used to assign access rights to a single user.

## Public Projects

A project can be made public under **Manage access → General access** by switching from _Restricted_ to
_All Kleinkram users_. Every user who can log in, including users who sign up later, then gets <Read/> on the
project and can find, view and download it without being added to a group. Public projects are marked with a
_Public_ badge and can be listed with the _Public projects_ filter of the project list.

Public access is always limited to <Read/>. To let someone upload or change data, add them (or one of their groups)
to the project as usual. Making a project public, or restricted again, requires <Delete/> on the project. Users with
<Write/> can still manage the other access rights of a public project.

Internally, public access is granted through a system access group (_All Kleinkram users_) that every user belongs
to implicitly. It is hidden from the group search and its members cannot be changed.

## User and Admin

By default, all individuals who access the system are classified as "Users." Users can only perform actions that they
have been explicitly granted permission to do.
"Admins" are a subset of Users who have complete and unrestricted access to the system.
Admins can perform any action without limitations.
