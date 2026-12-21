# Files

Kleinkram supports a variety of robotics data formats. All other files should be stored in a different Cloud Storage Solution like Google Drive.

| Extension                                    | Description                                                                                                                                             |
| :------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `.mcap`                                      | Standard container format for multimodal data (ROS2, Foxglove).                                                                                         |
| `.bag`                                       | Legacy ROS1 bag file. Optionally converted to MCAP on upload.                                                                                           |
| `.db3`                                       | ROS2 bag file (SQLite3).                                                                                                                                |
| `.svo2`                                      | ZED camera recording (v2)                                                                                                                               |
| `.tum`                                       | TUM trajectory, see [TUM trajectories](#tum-trajectories)                                                                                               |
| `.yaml` / `.yml`                             | YAML configuration files, shown with syntax highlighting                                                                                                |
| `.md`                                        | Markdown notes, rendered in the file preview                                                                                                            |
| `.csv`                                       | Comma, semicolon, tab or pipe separated tables, shown as a table preview; lines above the header (an export's date range, account) show above the table |
| `.log`                                       | Text logs and NovAtel receiver logs, see [Log files](#log-files)                                                                                        |
| `.sbp`                                       | Swift Navigation GNSS receiver logs (Swift Binary Protocol), see [SBP files](#sbp-files)                                                                |
| `.pdf`                                       | Reports and documents, shown page by page in the file preview                                                                                           |
| `.png` / `.jpg` / `.jpeg` / `.webp` / `.svg` | Images such as plots and camera snapshots, shown in the file preview                                                                                    |

Files with any other extension are not accepted. An import from Google Drive skips them: they show as **Skipped** in
the upload list with the extension that is not supported, and the rest of the folder is imported. Drive file names
keep their name, with the extension in lowercase (`Run.MCAP` becomes `Run.mcap`).

::: tip Requesting New File Types
If you need support for additional file types, please [open a new issue](https://github.com/leggedrobotics/kleinkram/issues/new) on GitHub.
:::

::: details Auto-converting `.bag` to `.mcap`
Auto-converting `.bag` to `.mcap` is disabled by default for all new projects. Kleinkram supports topic extraction and preview for both `.bag` and `.mcap` files.

Native translation of `.bag` files to `.mcap` (using `ros1msg` encoding) is supported but opt-in. We do not support native translation to `ros2msg`. Users are encouraged to use Actions for custom conversion needs.
:::

::: tip Compressing MCAP files
Compress `.mcap` files inside the file (chunk compression), not as a whole: a `.mcap.zst` or `.mcap.gz` is not
accepted. See [MCAP Chunking and Compression](./compression.md).
:::

## Log Files

`.log` is used by many tools for unrelated formats, so Kleinkram looks at the content of a `.log` file to pick its
preview. A log's page is laid out like the page of a recording: a **Messages** tab with a short summary and a table,
and the **Audit log**.

| Content                                     | Messages tab                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NovAtel OEM7 receiver log (binary or ASCII) | Receiver, position solution, message count and track length, then one row per log type (`INSPVAX`, `BESTPOS`, …) with its format, coverage, count and rate. Open a row to see its messages: positions and `VERSION` decoded, ASCII logs as text, other binary logs as the first bytes. A **Track** tab shows the track on a map.                                |
| Text                                        | Entries, errors and warnings, and the time of the first and last entry, then one row per level (`FATAL`, `ERROR`, `WARN`, `INFO`, `DEBUG`, `no level`) with its coverage, count and rate per minute. Open a row to see its entries. **All lines** below the table shows the file itself: filter by level or search; large logs show the first or the last 2 MB. |
| Anything else (another vendor's binary log) | None. The file is kept and can be downloaded.                                                                                                                                                                                                                                                                                                                   |

A NovAtel log is recognized by its message frames and their CRC-32 checksums; it needs no special name. The map and the
summary are read in the browser: the track is sampled across the whole file.

When a log is uploaded, Kleinkram reads it once in full and stores its log types or levels as the file's topics. This
sets the file's recording time to the first and last time stamp found:

- NovAtel: the GPS time of each message.
- Text: a date and time near the start of an entry (`2024-12-03 13:12:05.123`, ISO 8601 with `T` and a time zone, or
  ROS-style `[1733231525.123]`). A time without a time zone is read as UTC.

A line's level is a keyword near its start: in capitals (`ERROR:`, `| WARN |`), in brackets in any case (`[warning]`),
a glog prefix (`E1203 12:32:55`) or an Inertial Explorer prefix (`_WARNING_`, `_ERROR_`; `_MSG_` counts as `INFO`).

An entry is a line with a level or a time stamp, together with the lines that follow it without one, such as a
traceback. A log without any time stamp has no recording time and no coverage, but its levels are still counted. A quiet
stretch is not marked as missing data on a level's coverage bar: levels are events, not a stream.
Only an empty `.log` file is marked as corrupted.

Logs uploaded before this were not indexed until an administrator runs the topic stats backfill. Until then, a NovAtel
log's table shows what the browser found in the first 4 MB, and a text log shows only **All lines**.

NovAtel receivers name their logs with an uppercase extension (`.LOG`). File names are stored with a lowercase
extension: the upload dialog renames such a file to `.log` for you, and `klein upload` does so with `--fix-filenames`.

## SBP Files

`.sbp` files are logs of Swift Navigation receivers (Piksi, Duro) in the Swift Binary Protocol: a stream of frames, each
checked by a CRC-16. A file without a valid frame in its first 64 KiB is marked as corrupted. A log may start in the
middle of a frame, for example when the logger was started while the receiver was already sending.

When an SBP file is uploaded, Kleinkram reads it once in full and stores one topic per message type (`MSG_POS_LLH`,
`MSG_OBS`, `MSG_GPS_TIME`, …) with its count, coverage and rate. Message types without a name in Kleinkram's table show
as their number (`0x1234`). The recording time is the GPS time of the messages: `MSG_GPS_TIME` and `MSG_OBS` carry the
GPS week, navigation messages such as `MSG_POS_LLH` only the time of week, which is placed in the week of the last
`MSG_GPS_TIME`. Messages before the receiver knows the time, and messages without a time such as `MSG_HEARTBEAT`, are
counted without one. GPS time is converted to UTC with the 18 leap seconds in effect since 2017.

The file page shows on the **Messages** tab:

- **Solution**: the fix modes of the receiver's `MSG_POS_LLH` solutions (SPP, DGNSS, float RTK, fixed RTK, dead
  reckoning, SBAS) and their share.
- **Messages**: the number of messages and message types.
- **Track**: the length of the `MSG_POS_LLH` track.
- **Raw observations**: whether the log holds `MSG_OBS` and the broadcast ephemerides (`MSG_EPHEMERIS_GPS`,
  `MSG_EPHEMERIS_GAL`, …) that a single-point solution can be computed again from offline, without the receiver's
  corrections. That needs the ephemerides of GPS or Galileo. When every `MSG_OBS` is empty, the receiver tracked no
  satellite, which explains a log without a fix: check the antenna and its sky view.

The **Track** tab shows the `MSG_POS_LLH` positions on a map, colored by fix mode; a log without any position has no
**Track** tab. A log in which the receiver never had a valid GPS time has no recording time. The solution shares and
the track are read in the browser: the first 4 MB in full, and a larger file in windows sampled across its length.

## TUM Trajectories

A `.tum` file holds one pose per line in the format of the
[TUM RGB-D benchmark](https://cvg.cit.tum.de/data/datasets/rgbd-dataset/file_formats): `timestamp tx ty tz qx qy qz qw`,
separated by spaces. The timestamp is in seconds, the position in meters, and the orientation is a unit quaternion.
Lines starting with `#` are comments. This is the format that `evo_traj tum` reads.

```text
# timestamp tx ty tz qx qy qz qw
1787732218.377612352 -2.699688906 0.232149800 0.421528603 0.999822080 0.000768671 -0.001089515 0.018815322
```

The upload is rejected if the first pose line has fewer than eight columns. The file page shows:

- **Preview**: the number of poses and their rate, the duration, the path length with mean and peak speed, the extent,
  and checks for gaps in the timestamps (steps more than three times as long as the usual one), timestamps out of order,
  quaternions that are not of unit length and lines that are not poses. Below them, the trajectory seen from the top
  (XY), the side (XZ) or the front (YZ) at equal scale, colored by time, and position, speed and yaw over time. Hovering
  the trajectory or a chart marks the same pose in all of them.
- **Poses**: a table of all poses.

The preview reads the first 32 MB of the file (about 300 000 poses); for a larger file it says so.

If the timestamps are Unix time, the first and the last pose set the recording time of the file, as for a bag. Timestamps
that count from zero or from the time since boot leave the recording time empty.

## Recording, Upload and Creation Times

Kleinkram keeps two kinds of times apart:

| Name         | Of                     | Meaning                                                                                  |
| ------------ | ---------------------- | ---------------------------------------------------------------------------------------- |
| **Recorded** | File, mission          | The time of the first (and last) message, read from the file. A mission spans its files. |
| **Uploaded** | File                   | When the current version of the file was uploaded.                                       |
| **Created**  | File, mission, project | When it was added to Kleinkram; for a file, when its first version was uploaded.         |

Nobody can change these times by hand. The recording time comes from `.bag`, `.mcap`, `.db3`, `.tum`, `.log` and `.sbp` files
with time stamps between the years 2000 and 2100. A recording in simulation time, or with a clock that counts from
boot, has a duration but no recording time. Other files, such as a `.yaml` or a `.svo2`, have neither; they show `–`.
A mission's recording time spans the recording times of the current versions of its files, so it changes when files
are added, replaced, moved or deleted.

For a date that the files do not carry, e.g. the day of an experiment in simulation, give the project a metadata field
of type date (see [Metadata](../getting-started.md#mission-level-metadata)). A date field holds a calendar day without
time and time zone, written `2023-02-12` in the API and the CLI.

The web UI shows times in the time zone of your browser; hover over a time to see it with its offset and in UTC. The
API and the CLI use UTC. A date range filter on **Recorded** finds the missions and files whose recording overlaps the
range; missions and files without a recording time never match it.

## File Versions

A mission cannot hold two files with the same name, but a file can have several versions. If a file of that name exists,
the upload dialog offers **Upload as new version**. With the CLI, use `klein upload --new-version` (see the
[CLI reference](../python/cli.md#uploading-a-new-version)), with the SDK `new_version=True`.
Editing the README of a mission in the web interface also creates a version.

- The file keeps its UUID, links, name and categories. Everywhere else in Kleinkram it stands for its current version:
  size, topics, recording times, previews and downloads.
- A new version becomes current once it is completely uploaded and was read successfully. Until then, nothing changes. If
  it cannot be read, the previous version stays current.
- With more than one version, the file page shows a **Versions** tab to download, restore, keep or delete them. They are
  downloaded as `name.v1.mcap`.
- **Restore** copies an older version and makes the copy the current one. No other version is removed.
  The open file page reloads the preview when a restored or uploaded version becomes current.
- **Versions that are not current are deleted after 30 days**, unless you select **Keep forever**. The tab shows how many
  days are left. Deselecting it starts another 30 days.
- The current version is never deleted automatically, and cannot be deleted on its own. Deleting a file deletes all of its
  versions.
- Every version takes up its own storage space.
- A moved or renamed file keeps its versions: whoever can read the target mission can read the older ones too. A copy
  starts with the current version only.

Uploading or restoring a version and keeping one forever need the same rights as renaming the file, deleting one the same
as deleting the file, see [File access](../access-control/file.md).

## Audit Log

The **Audit log** tab of a file lists who uploaded, downloaded, renamed, moved, restored or deleted what and when, grouped
by day. It shows the newest 100 events; **Show older events** loads the next 100. Filter it for changes or downloads.
Rows that stand for several events, such as repeated downloads, can be expanded.
Moves name the missions you can read; others are shown as "another mission" or "deleted mission".
Changes made with a [personal API key](../access-control/api-keys.md) name the key next to the user. Changes made by
an action run name its template, also after the run was deleted; only the link to the run is gone then.
Expanding a row shows how each event was made, e.g. "via web app sign-in", "via CLI sign-in" or "via personal API key
“laptop”", and the IP address and user agent of the request behind it. Admins see the address and user agent on every
event, other users only on their own. Events Kleinkram writes on its own, such as processing an upload, record neither.

A **Download** row means Kleinkram handed out a link that the browser, the CLI or an action used right away. Whether
the transfer finished is not recorded. A [download link](#download-links) has a row of its own, "Created download
link", with how often it was used; expand it to see each use.

## Download Links

**Copy download link** in the menu of a file copies a link that anyone who has it can download the file with, without
signing in, for 7 days. Use it to hand a file to someone without a Kleinkram account, or to download on a machine where
you are not signed in (`curl -LO <link>`, `wget --content-disposition <link>`).

- The link always serves the version that was current when you created it, also after a new version is uploaded.
- It stops working when it expires, when it is revoked, or when the file or that version is deleted.
- Every download through the link is written to the [audit log](#audit-log) of the file, with the IP address and user
  agent of whoever used it. Uses from the same client within an hour are one entry that counts them and keeps the
  address and user agent of the first. A client is one IPv4 address or one IPv6 `/64` network. You see the address and
  user agent on the links you created; admins see them on every link.
- One client can open download links at most 60 times a minute. Further requests get `429 Too Many Requests` with a
  `Retry-After` header that says how many seconds to wait.

To revoke a link before it expires, expand its row in the audit log and choose **Revoke link**. Anyone who opens it
afterwards gets an error; downloads that already started are not stopped. You can revoke the links you created while
you can still read the file, and users with write access to the file can revoke anyone's.

Creating a link needs the same rights as downloading the file, see [File access](../access-control/file.md).

## Importing from Google Drive

If the operator of your Kleinkram instance turned the import on, the upload dialog has a **From Google Drive** tab.
Paste the link of a file shared with _Anyone with the link_; the server downloads it and processes it like an upload,
and its progress shows on the **Uploads** page. Folders can be imported only if the server has a Google service account.
Without the tab, the import is off on your instance: download the files and upload them from your computer or with
`klein upload`.

## File States

In the Kleinkram UI the file states are displayed as icons. Hovering over the icon shows the state and, for errors,
what went wrong.

| Icon                                                                                          | Name             | Description                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <span class="material-symbols-outlined" style="color: green">check_circle</span>              | OK               | The file is stored and was processed.                                                                                                                                                                                                                                                                                           |
| <span class="material-symbols-outlined" style="color: orange">arrow_upload_progress</span>    | Uploading        | The file is being uploaded or processed. It switches to OK when done, and to Error if it is still uploading after 12 hours. An upload that stopped (e.g. the tab was closed) blocks new uploads of the file until then; whoever started it, or anyone with Delete rights, can end it with **Cancel upload** in the file's menu. |
| <span class="material-symbols-outlined" style="color: red">sentiment_very_dissatisfied</span> | Corrupted        | The content does not match the file type, or the file cannot be read (e.g. an `.mcap` without a summary section). Kleinkram tries to [recover](../actions/triggers.md#automatic-mcap-recovery) a corrupted `.mcap` file. Otherwise check the file locally, e.g. with `mcap doctor`, and upload a fixed copy as a new version.   |
| <span class="material-symbols-outlined" style="color: red">conversion_path_off</span>         | Conversion Error | The file was read, but converting it (`.bag` to `.mcap`) or saving the extracted topics failed. If the file is valid locally, contact an admin.                                                                                                                                                                                 |
| <span class="material-symbols-outlined" style="color: red">error</span>                       | Error            | Something else went wrong, e.g. the upload timed out. Contact an admin to find out more.                                                                                                                                                                                                                                        |

::: info Checking the content of an upload
The server does not compare the content of a file with what you uploaded. Use `klein verify` to check that the files
in a mission have the same size and hash as your local files (see the [CLI reference](../python/cli.md#verifying-resources)).
:::

Once an upload is confirmed, its content is final: the credentials used for the upload can no longer change it.

If an upload is confirmed but its data never reached the file storage (e.g. the transfer was interrupted), the upload
fails with _File not found in storage. Upload it again._ Upload the file again; the CLI does the same with `klein upload`.

Uploads from your computer fail if its clock differs from the server's by more than 15 minutes. The upload dialog then
shows _System clock is out of sync._ once you add files and does not start the upload; `klein upload` fails with
`RequestTimeTooSkewed`. [Imports from Google Drive](#importing-from-google-drive) are not affected. Sync the clock (e.g. turn on automatic time) and
upload again.

::: details Advanced File States
These states are typically only relevant for administrators or debugging purposes.

| Icon                                                                           | Name       | Description                                                                                                             |
| ------------------------------------------------------------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------- |
| —                                                                              | Converting | The `.mcap` that Kleinkram creates from an uploaded `.bag` is being written.                                            |
| —                                                                              | Canceled   | The upload was canceled before it finished. Canceled uploads are removed after 24 hours.                                |
| <span class="material-symbols-outlined" style="color: red">pulse_alert</span>  | Lost       | The file is in the database but cannot be found in the file storage (checked every night). Contact an admin.            |
| <span class="material-symbols-outlined" style="color: green">helicopter</span> | Found      | The file was in the file storage but not in the database, and was restored. Older versions of Kleinkram set this state. |

:::

## Topics on the File Page

The file page of a `.mcap`, `.bag` or `.db3` lists its topics. Next to the message count it shows:

- **mean Hz**: the message count divided by the time between the first and the last chunk that holds the topic. A
  topic that starts late or stops early gets its real rate, not one averaged over the whole recording. One-shot topics
  such as `/tf_static` (seen in fewer than 5 chunks of a file with at least 5) and single messages have no rate and
  show `—`.
  `.db3` files, and `.bag` files that are not indexed for per-topic statistics yet, show the message count divided by
  the duration of the whole recording instead.
- **Coverage**: 20 slices of the recording, filled where the topic has data. Hover the strip for the first and last time
  the topic was seen. A topic that stays silent for much longer than its own rate gets a warning under the strip;
  hatched slices mark a pause of the whole recording.

Both are read from the file's chunk index, so they are exact to one chunk. Kleinkram stores them when it processes a
file and backfills them for older files. Until a `.mcap` has been backfilled, the page reads them from the file itself;
a `.bag` shows them only once they are stored.

Expanding a topic previews its messages in the browser. A `.db3` is downloaded whole before its messages can be read,
so the preview shows how far that download is. To decode a `.db3`, the preview uses the message definitions that
rosbag2 stores in the file (Iron and newer). Older files have none; for those, Kleinkram knows a few common types
(`sensor_msgs/Image`, `CompressedImage`, `PointCloud2` and `grid_map_msgs/GridMap`). Messages of other types show as
raw bytes.

Previews load only the messages on screen. Under a preview of single messages, such as a point cloud, a scrubber spans
the whole recording with a mark for each loaded message; click or drag it to jump to any message, which loads it and its
neighbors. Hatched parts of the track are gaps in the topic. Lists of messages, such as strings or transforms, have a
row for every message of the topic and load rows as they scroll into view. ROS logs load in order and continue when you
scroll to the end. A `.db3` has no index of where its messages lie, so its previews load front to back up to the message
you pick. The button in the top right corner of every preview shows it on the whole screen; press Esc or the button
again to return.

## Details Tab

The **Details** tab of a `.mcap` lists what the file says about itself: the library that wrote it, its profile
(`ros1`, `ros2`, …), the number of chunks and their compression, how much smaller the chunk data is than uncompressed,
and the pauses of the whole recording. The file's metadata records follow below. See
[MCAP Chunking and Compression](compression.md) for what the chunk size and the compression change.

A pause also shows in orange next to the duration at the top of the page. Its length is an upper bound: a pause is
found as one chunk spanning far more time than the others, and lies somewhere inside that chunk.

## MCAP Attachments

When a `.mcap` embeds files (such as calibrations, URDFs or reports), its page shows a read-only **Attachments** tab.
Select rows to download several at once. The page URL keeps the tab and open attachments, and **Copy link** in a row's
menu copies a direct link to that attachment.

Expand a row to preview it: JSON, YAML, XML and plain text show inline; CSV shows as a table; Markdown renders like a README and shows
images from the same recording by their path relative to it (`![Map](../figures/map.png)`); GPX shows on a map; `.log` opens
in the log viewer with level chips; PDFs show page by page; PNG, JPEG, WebP, GIF, BMP, AVIF and SVG images show
in the page and MP4, WebM and Ogg videos play there; and HTML renders with its scripts, isolated from Kleinkram (**Source** switches
rendered previews to raw text). Previews that render the whole attachment stop at 16 MB; larger attachments and other
types can only be downloaded.

Whether an HTML page may load libraries and map tiles from the internet depends on whether the instance has an
[attachment sandbox host](../../development/self-hosting.md#attachment-sandbox). Without one, the page starts offline
and **Load external resources** lets it load them.

The search box matches names, suggests terms and values as you type, and supports:

| Term                | Matches                                            |
| ------------------- | -------------------------------------------------- |
| `folder:inspection` | attachments whose path contains `inspection/`      |
| `type:json`         | the file extension or the media type               |
| `name:review`       | the file name without its folder                   |
| `<field>:<value>`   | JSON or YAML attachments with that field and value |

Switch from **Rows** to **Fields** to view JSON and YAML contents as columns with dot paths (such as
`settings.thresholds.face`).

The tab lists up to 1,000 attachments of a recording, in file order. An attachment that the recording's own attachment
index leaves out, or points to the wrong place in the file, is not listed either; the tab says how many are missing.
The messages and topics of the recording are read as usual, and `mcap recover` writes a copy with a correct index.

## Downloading Several Files

Select files in the file table of a mission and click **Download**.

- In Chrome, Edge and other Chromium browsers, Kleinkram asks for a folder and saves the files into it one after the
  other. A file of the same name in that folder is replaced. A notification shows the progress and can cancel the
  download; a canceled file is not left half-written.
- Other browsers, such as Firefox and Safari, start one download per file into their download folder. For more than 10
  files, Kleinkram asks first and offers the equivalent `klein download` command.

For large selections or whole missions, use `klein download`: run again, it skips files already downloaded with the
right hash, or with the same size when the server has no hash for the file (see the
[CLI reference](../python/cli.md#downloading-resources)). If a download fails the hash check, the CLI discards the
incoming file and keeps any previous copy.

## Moving and Copying Files

To move or copy files into another mission, select them in the file table of a mission and click **Move**. The dialog
lets you:

- choose **Move** or **Copy**. A copy keeps the originals; the data is copied on the server, nothing is downloaded.
- pick any mission you may add files to, also of another project, or create a **new mission** in place (with the
  metadata the project requires).
- resolve name conflicts. A mission cannot hold two files with the same name. Files whose name is taken in the target
  mission are marked; give them a new name or skip them.
- copy the equivalent `klein file move` / `klein file copy` command.

Moving needs <Delete /> rights on the files, copying <Read /> rights; both need <Create /> rights on the target
mission. Action keys cannot move or copy files; [personal API keys](../access-control/api-keys.md) can, within what
they reach.

Both are all-or-nothing: if a name conflict is left, Kleinkram rejects the request, lists the conflicting names and
changes nothing. A copy keeps the topics, dates and hash of its original. Categories belong to a project, so a copy into
another project has none.

The data of a copy is copied in the background. Until then the copy is listed as `UPLOADING` and its name is taken; the
file table refreshes itself while a listed file is `UPLOADING`. Closing the page or stopping `klein file copy` does not
stop the copy. If it fails, also after two retries, the copy is marked as failed with a reason: delete it and copy the
file again. Deleting a copy that is not finished stops it. Deleting, moving
or renaming the original in the meantime does not affect the copy. The audit log entry and the upload
[trigger](../actions/triggers.md) follow once the copy is finished.

To share only a subset of a mission with other people, copy the files into a new mission of a project they can access.
