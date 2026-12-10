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
- open your profile, sessions or the admin pages.

These need a regular login.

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

## Audit

The audit log of a file names the key next to the user, e.g. "Ada Lovelace · key upload script on lab PC". Creating,
regenerating and revoking a key are recorded in the audit log on the System page.

## Leaked Keys

Revoke a key you suspect leaked. Secret scanners can find leaked keys with this regular expression:

```text
kk[ap]_[0-9A-Za-z]{36}
```
