# Audit Log of Projects and Missions

Kleinkram records who changed a project, its missions and their metadata, and when. Each entry names the fields that
changed with their values before and after, for example "Renamed the mission **run 1** to **run 2**" or "Changed the
metadata of **run 2**: weather sunny → **rainy**".

## Where to Find It

- **Project page → Audit log**: the changes to the project, to all of its missions and to who has access to it.
- **Mission page → Audit log**: the changes to the mission and its metadata.
- **System → Audit log** (admins): every project and mission change of the instance, in the area _Projects_, next to
  file, access group and system events.

Both tabs need <Write/> on the project; users with <Read/> do not see them. A project or mission audit log can be
filtered by event type, actor and time, paged back with _Load older entries_ and saved with _Export CSV_. The IP address
and user agent of the request behind an entry are personal data of whoever made the change: only admins and that person
see them.

The API equivalents are `GET /projects/{uuid}/audit-log` and `GET /missions/{uuid}/audit-log`.

## What Is Recorded

| Subject         | Events                                                                                               |
| --------------- | ---------------------------------------------------------------------------------------------------- |
| Project         | created, renamed, description or settings changed, made public or restricted, README edited, deleted |
| Mission         | created (with its first metadata), renamed, moved to another project, deleted                        |
| Mission         | metadata values set, changed or removed                                                              |
| Metadata fields | created or copied, renamed, type, description or _required_ changed, deleted                         |
| Categories      | created, description changed                                                                         |

A changed README is recorded by its version, length, SHA-256 and the number of lines added and removed, not by its
text; the README keeps its own versions. The README of a mission is a file, so its changes are in the file's
[audit log](./files.md#audit-log).

A moved mission appears in the audit logs of both projects. A deleted project or mission keeps its entries, named as it
was called when it was deleted; it is no longer linked. Uploads, downloads and other changes to files are in the audit
log of each file.
