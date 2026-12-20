# API Keys

An API key lets a script, or `klein` on a machine without a browser, act as you. You choose what it reaches and the
highest right it has; it never gets more than your own access. Use it with `klein login <server> --key <key>` or the
`KLEINKRAM_API_KEY` environment variable (see [Setup](../python/setup.md#authentication)).

Kleinkram has two kinds of keys. You create and manage **personal keys** (prefix `kkp_`) yourself; this page describes
them. Kleinkram creates an **action key** (prefix `kka_`) for each action run; it reaches the mission of the run and
stops working when the run ends (see [Action Level](./action.md)).

## Creating a Key

In the web app, open **Profile → API keys** and choose **Create API key**, or run `klein key create` (see the
[CLI](../python/cli.md#api-keys)). On a project or mission page, **⋯ → Create API key** opens the same dialog with that
project or mission already selected. A key has:

| Setting    | Choices                                                                                                                                                                                                                                                                                                                         |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name       | Says where the key is used, e.g. "upload script on lab PC". You can rename the key later.                                                                                                                                                                                                                                       |
| Expires    | 7, 30, 60 or 90 days, or a day of your choice within the next 365 days. Every key expires.                                                                                                                                                                                                                                      |
| Access     | **All projects**: every project you can access, including projects you get access to later. **Selected projects and missions**: up to 100 projects and missions; a project includes all its missions. Before you type, the list shows up to 20 projects and missions you can access; search by name, or type `project/mission`. |
| Permission | <Read/> to view and download, <Create/> to also upload files and create missions, <Write/> to also edit files, missions and metadata, <Delete/> to also delete. The default is <Read/>.                                                                                                                                         |

Kleinkram shows the key once, together with a ready `klein login` command, and stores only a hash of it. Copy it
before you close the dialog. A lost key cannot be shown again; regenerate it instead.

## What a Key May Do

Every request with a key is checked twice: against the key and against your own rights at that moment. A key with
<Delete/> on a project where you have <Read/> can only read there, and when you lose access to a project, your keys
lose it too.

A key that lists a mission can read the mission's project (its name and settings), but not change it or reach its
other missions.

A key never acts as an admin, even when you are one: it has the rights of your access groups only. A key cannot:

- create, list, rename or revoke keys,
- create projects or access groups, or change access groups and the access of projects,
- open your profile, sessions or the admin pages,
- get a token for the [layouts shared in the Lichtblick preview](../files/foxglove-preview.md#layouts-shared-with-the-project).

These need a regular login.

On an instance that admits only its own organization, a key works only while the email stored for your account is on
one of the instance's allowed domains (and, for a domain that requires it, your last Google sign-in was with the
organization's Google Workspace). It is refused while that is not the case, for example after the instance's list of
domains changed, and works again once your email qualifies again.

When an admin changes your email, Kleinkram revokes all your personal keys; create new ones after your next sign-in.

## Managing Keys

**Profile → API keys** lists your keys with what they reach, their permission, their expiry and when they were last
used (hover for the date, the address and the client version of that request). Revoked and expired keys stay in the
list, grayed out, for 30 days.

The ⋯ menu of a key has:

- **Activity**: the files the key changed and the requests made with it (time, method, path, status and address).
  Requests are kept for 90 days.
- **Rename**.
- **Regenerate**: a new key with the same name and access and a new expiry. The old key stops working at once. This
  works for an expired key too.
- **Revoke**: the key stops working at once.

`klein key list` and `klein key revoke` do the same from the command line.

**Profile → Sessions → Sign out all other sessions** can revoke all your active keys at once, together with your other
logins. An admin who signs a user out of all logins (**Access control → Users**, ⋯ menu, **Sign out all logins**) can
revoke that user's keys the same way, for example when someone leaves. Keys of actions are not affected, as they end
with their action.

## Audit

Every audit log entry records how the request behind it signed in: in the web app, with `klein login`, with a personal
key, with an action key, or by Kleinkram itself (the worker, triggers and scheduled jobs). An entry made with a personal
key names the key, e.g. "via personal API key “upload script on lab PC”". The entry keeps the name the key had at the
time, also after the key is revoked or deleted. The key itself is never stored in the log, only its name and the hint
the list shows (e.g. `kkp_…a1b2`).

The audit log of a file names the key next to the user, e.g. "Ada Lovelace · key upload script on lab PC". Creating,
renaming, regenerating and revoking a key are recorded, with who did it, in the audit log on the System page; a key an
admin revoked names its owner. An admin who clicks the key of an entry there sees everything that key did, together
with when it was created, renamed, regenerated and revoked.

## Leaked Keys

Revoke a key you suspect leaked. Secret scanners can find leaked keys with this regular expression:

```text
kk[ap]_[0-9A-Za-z]{36}
```
