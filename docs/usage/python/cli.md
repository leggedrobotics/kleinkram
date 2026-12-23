# Command-Line Interface (CLI)

Ensure you have installed the Kleinkram CLI and authenticated as described in the [Setup Guide](./setup.md).

## Getting Started

Here is a quick example of a common automated workflow: creating a project, uploading data, and launching a Kleinkram action.

```bash
# 1. Create a Project and Mission
klein project create testProject --description "Just a Test Project for running actions"
echo "123" > test.yml
klein upload --project testProject --mission testMission --create test.yml

# 2. List Existing Kleinkram Action Templates
klein template list

# 3. Launch an action (assuming an action template named "extract-metadata" exists)
klein execution launch extract-metadata --project testProject --mission testMission --follow
```

## How Arguments Work

All commands follow the same conventions:

- **The thing a command acts on is a positional argument**, for example the mission in `klein mission info <mission>`
  or the files in `klein upload <files>...`.
- **Options can go before or after the files.** `klein upload -p p -m m data.mcap` and
  `klein upload data.mcap -p p -m m` do the same. To pass a file whose name starts with `-`, put `--` before it:
  everything after `--` is a file, e.g. `klein upload -p p -m m --fix-filenames -- -weird-name.mcap` (a name in a
  mission must not start with `-`, so `--fix-filenames` uploads it as `_weird-name.mcap`).
- **The scope is given with flags.** A mission always belongs to a project, so `--project` (`-p`) narrows down
  which mission you mean, and `--mission` (`-m`) narrows down which file you mean.
- **Projects, missions and templates can be given by name or by ID.** Wherever a command expects one, both work.
- **Deleting asks for confirmation.** Pass `--yes` (`-y`) to skip the prompt, e.g. in scripts. In a
  non-interactive session (no terminal attached), `--yes` is required.
- **Short flags mean the same thing across commands:** `-p` is the project, `-m` the mission, `-M` sets a metadata
  field, `-y` confirms, `-f` follows logs and `-h` shows the help of any command. See below for the exceptions.

```bash
klein mission info testMission -p testProject
klein file delete data.bag -p testProject -m testMission --yes
```

::: warning Exceptions to the short flags
A few short flags still mean something else on some commands. The deprecated ones print a warning and are removed in
version 1.0.0; use the long option instead.

| Short flag | Usual meaning                      | Other meaning                                                            | Status     |
| ---------- | ---------------------------------- | ------------------------------------------------------------------------ | ---------- |
| `-r`       | `--recursive` (`upload`, `verify`) | `--max-runtime` on `template create` / `create-version`                  | Current    |
| `-y`       | `--yes`                            | `--type` on `trigger create` / `update`                                  | Deprecated |
| `-f`       | `--follow`                         | the file on `file info` / `delete`, `--filename` on `execution download` | Deprecated |
| `-m`       | `--mission`                        | `--cpu-memory` on `template create` / `create-version`                   | Deprecated |
| `-p`       | `--project`                        | `--oauth-provider` on `login`                                            | Deprecated |

:::

## Global Options

These options go before the command, e.g. `klein --no-verbose file list -m testMission`.

| Option                | Effect                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--no-verbose`        | Output for scripts: `list` commands print one ID per line instead of a table, `info` commands print JSON, `upload` and `download` show no progress bars, and errors are shorter. When listing files, files that are not in the `OK` state are printed to stderr instead of stdout. `upload`, `download` and `verify` still print every problem on stderr, and their exit code does not change (see [Exit Codes](#exit-codes)). |
| `--max-lines <n>`     | Maximum number of rows in the tables of `upload` and `file inspect`. `-1` prints all rows. `list` commands take `-n` instead.                                                                                                                                                                                                                                                                                                  |
| `--debug`             | Show the Python traceback when a command fails, and write the log file at `DEBUG` level. The log file then has a line for every request to the server, with its request ID.                                                                                                                                                                                                                                                    |
| `--log-level <level>` | Log level for the log file (`DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL`). Each run writes a log file to `~/.local/state/kleinkram/` (on Windows `%LOCALAPPDATA%\kleinkram`).                                                                                                                                                                                                                                               |
| `--version`, `-v`     | Print the CLI version.                                                                                                                                                                                                                                                                                                                                                                                                         |

```bash
# the IDs of all bag files in a mission, for use in a script
klein --no-verbose file list -p testProject -m testMission "*.bag"
```

When a request to the server fails, the error ends with the request ID of that request, which identifies it in the
server's logs. Quote it when you report the problem:

```text
╭──────────────────────────── Internal Server Error ────────────────────────────╮
│ The Kleinkram backend server at:                                              │
│   https://datasets.example.org/api encountered an internal error.             │
│                                                                               │
│ Internal server error                                                         │
│                                                                               │
│ Request ID: 4bf92f3577b34da6a3ce929d0e0e4736                                  │
╰───────────────────────────────────────────────────────────────────────────────╯
```

With `--no-verbose`, the one-line error ends with `(Request ID: 4bf92f3577b34da6a3ce929d0e0e4736)`.

## Exit Codes

`upload`, `download` and `verify` process every file, report each problem on stderr, and then exit with a code that
says whether everything you asked for happened, like `cp`, `rsync` or `sha256sum -c`. The exit code is the same with
and without `--no-verbose`; that option only changes how much is printed.

| Code  | Meaning                                                                                                 |
| ----- | ------------------------------------------------------------------------------------------------------- |
| `0`   | Every requested file was handled.                                                                       |
| `1`   | At least one requested file was not uploaded, downloaded or verified; each one is named on stderr.      |
| `2`   | The command line is wrong (unknown option, missing argument).                                           |
| `130` | Interrupted with Ctrl+C. Uploads and downloads that were running are canceled; finished files are kept. |

What counts as handled:

- **`upload`**: the file is in the mission, either uploaded now or already there with the same content. A file whose
  upload failed, or whose name is taken by a file with different content (or content that cannot be compared yet), is
  not.
- **`download`**: the file is in the destination, either downloaded now or already there with the right hash (or with
  the same size, when the server has no hash for the file). Files that are skipped because a local file with the same
  name differs (use `--overwrite`), because the remote file is corrupted (use `--include-corrupt-files`) or not in a
  downloadable state, or that fail the hash check, are not. Non-`.mcap` files skipped by `--topics` / `--start-time` /
  `--end-time` only get a warning.
- **`verify`**: the file is in the mission with the same size and hash. A file that is still being uploaded or
  processed is not verified yet: run `klein verify` again later.

Files left out on purpose with `--skip` do not change the exit code.

```bash
# stop a script if anything did not make it
klein --no-verbose upload -p testProject -m testMission -r ./recordings || exit 1
klein --no-verbose verify -p testProject -m testMission -r ./recordings || exit 1
```

## Servers and Login

| Command                    | What it does                                                                                                                    |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `klein login <url>`        | Adds the server behind the web app address `<url>`, makes it active and logs in.                                                |
| `klein login`              | Logs in to the active server again.                                                                                             |
| `klein login --headless`   | Prints the login code instead of opening a browser.                                                                             |
| `klein login --key <key>`  | Stores an API key for the active server (add `<url>` if none is set up yet).                                                    |
| `klein login --user <id>`  | Development only: picks the user of the `fake-oauth` provider (`--oauth-provider fake-oauth`) without a browser.                |
| `klein host`               | Lists the saved servers and marks the active one.                                                                               |
| `klein host list`          | Same as `klein host`.                                                                                                           |
| `klein host use <name>`    | Makes a saved server the active one.                                                                                            |
| `klein host remove <name>` | Forgets a server and its login.                                                                                                 |
| `klein logout [--all]`     | Logs out of the active server (all servers with `--all`). The server ends the session, so copies of the token stop working too. |

See the [Setup Guide](./setup.md#authentication) for how the login works.

### API Keys

Personal API keys let scripts and `klein` on other machines act as you (see
[API Keys](../access-control/api-keys.md)). Managing them needs a regular login, not an API key.

| Command                                 | What it does                                                                                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `klein key list`                        | Lists your keys, including those revoked or expired in the last 30 days; with `--no-verbose` only the UUIDs of the active keys.                  |
| `klein key create <name>`               | Creates a key and prints only the key, so `$(klein key create …)` captures it. What it reaches and when it expires go to stderr.                 |
| `klein key create -p <project>`         | The key reaches this project (name or UUID). Repeat for several projects.                                                                        |
| `klein key create -m <project/mission>` | The key reaches this mission (`PROJECT/MISSION` or UUID). Repeat for several missions; combine with `--project`. Up to 100 in total.             |
| `klein key create --all-projects`       | The key reaches every project you can access, now and later.                                                                                     |
| `klein key create --permission <p>`     | The highest permission: `read` (default), `create` (also upload), `write` (also edit) or `delete`. The key never gets more than your own rights. |
| `klein key create --expires-in <days>`  | Days until the key expires, 1 to 365 (default 30).                                                                                               |
| `klein key revoke <key>`                | Revokes a key by UUID or name, after asking; `--yes` skips the question.                                                                         |

```bash
# read-only access to one mission for a week, stored on a robot
key=$(klein key create "robot-07 uploads" -m forest/run_04 --expires-in 7)
ssh robot-07 klein login datasets.example.org --key "$key"
```

## Core Workflows

### Listing Resources

Every resource has a `list` command. The positional arguments filter by name, ID or glob pattern.

A table shows the newest 20 entries, and a line on stderr says how many there are in total. `-n`/`--limit` sets the
number of entries, `-n 0` lists all of them. With `--no-verbose` a `list` command prints every ID unless `-n` is given.

A table always prints IDs in full. When the terminal is too narrow for the whole table, it hides the less important
columns (for files: `categories`, `size`, `project`, `recorded`, `mission`, in this order) and names them in a line
on stderr. When even the name and the ID do not fit, the entries are printed one below the other, field by field.

```bash
# List the projects your user has access to
klein project list

# List the missions of a project
klein mission list --project testProject

# List the files of a mission, the newest 100 or all of them
klein file list --project testProject --mission testMission -n 100
klein file list --project testProject --mission testMission -n 0

# List the bag files of every mission whose name starts with "2024"
klein file list --mission "2024*" "*.bag"

# canceled files are hidden by default; show them, or filter by state (repeat the flag for several states)
klein file list -p testProject -m testMission --include-canceled
klein file list -p testProject -m testMission --include-states ERROR --include-states CORRUPTED
klein file list -p testProject -m testMission --exclude-states OK
```

#### Recording Times and Sorting

The tables of `klein mission list` and `klein file list` have a `recorded` column: the time of the first message in
UTC (`2024-03-14 08:12Z`), the days alone for a recording longer than one day (`2023-07-02..07-04`), and `–` for a
file without a recording time, such as a `.yaml` or a recording in simulation time. A mission's recording time spans
the recording times of its files.

| Option                     | Effect                                                                                                                                                                                        |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--recorded-after <time>`  | Only missions or files whose recording ends at or after this.                                                                                                                                 |
| `--recorded-before <time>` | Only missions or files whose recording starts at or before this.                                                                                                                              |
| `--sort <key>`             | Sort by `name` (A to Z), `recorded`, `created`, `size` or, for files, `uploaded` (newest or largest first). Missions and files without a recording time come last. `-n` keeps the first ones. |

A date covers a whole UTC day (`2024-03-14`, `20240314` or `2024-074`), week (`2024-W11`, Monday through Sunday),
month (`2024-03`) or year (`2024`). `--recorded-after` uses the start of the period and `--recorded-before` uses its
end. For example, using `2024-03` for both bounds lists recordings that overlap March, including those that start
before March or end after it.

An ISO 8601 timestamp (`2024-03-14T10:00+01:00`) specifies an exact instant. Times without an offset are UTC.
Both filters exclude missions and files without a recording time.
Without `--sort`, a table groups the entries by project and mission.

```bash
# the missions recorded on 14 March 2024 (UTC), the latest recording first
klein mission list -p testProject --recorded-after 2024-03-14 --recorded-before 2024-03-14 --sort recorded

# the 10 files uploaded last
klein file list -p testProject --sort uploaded -n 10
```

`klein file info` shows a file's `recorded start`, `recorded end` and `duration`, when its current version was
`uploaded` and when its first version was `created`. `klein mission info` shows the mission's `recorded start` and
`recorded end`. All times are in UTC (`2024-03-14T08:12:04Z`); with `--no-verbose` they are ISO 8601 in UTC, and `null`
when unknown. A recording in simulation time has a duration but no recording start or end. The JSON of a file keeps
`date`, the recording start if known and the upload time otherwise, for scripts that read it; use `recording_start`
and `uploaded_at` instead.

### Downloading Part of a Recording

`.mcap` files carry an index, so the CLI can fetch only the messages you ask for
instead of the whole file:

```bash
klein download --dest ./slice --topics /rosout \
  --start-time 2026-09-18T08:08:28Z --end-time 2026-09-18T08:08:38Z <file>
```

For recordings with uncompressed chunks both `--topics` and the time window cut
the transfer; with compressed chunks only the time window does. See
[Partial Download](../files/partial-download.md) for the numbers and the
caveats.

To see what a recording holds before fetching any of it, read its summary:

```bash
klein file inspect <file>              # topics, counts, rates, coverage, time range, chunk layout
klein file inspect --schemas <file>    # also the message definitions
klein file inspect --metadata <file>   # also the content of the metadata records
```

This transfers the file's index only, usually well under a percent of it.

### Uploading Resources

Use the `upload` command to send local files to a mission.

```bash
klein upload --project testProject --mission testMission data.bag metadata.yaml
```

You can also use glob patterns and wildcards to upload multiple files efficiently:

```bash
klein upload --project testProject --mission testMission *.bag
```

To upload files from subdirectories, pass a directory with `--recursive` (`-r`). The CLI collects every file with a
supported type below it, in any case (`REC.MCAP` too), and lists the files of other types it leaves out. Hidden files
and directories are ignored. A file whose name doesn't follow the naming rules stops the upload, unless you add
`--fix-filenames` or `--skip` (see below):

```bash
klein upload --project testProject --mission testMission --recursive ./recordings
```

Or pass a **quoted** `**` pattern, which the CLI expands itself:

```bash
klein upload --project testProject --mission testMission '**/*.mcap'
```

::: warning Quote `**` patterns
Shells handle `**` differently. zsh and fish match files at every depth. bash (without `shopt -s globstar`), sh and
PowerShell on Linux / macOS treat `**` like `*`, so they match only one directory level and silently miss deeper
files. PowerShell and cmd on Windows don't expand wildcards at all. Quoting the pattern, or using `--recursive`, gives
the same result in every shell.
:::

Kleinkram stores files flat in a mission, under their file name only. If two of the selected files have the same
name (e.g. `run1/data.mcap` and `run2/data.mcap`), the upload is refused before anything is sent.

`klein verify` accepts the same directories, `--recursive` and patterns.

To see what an upload would do before running it, add `--dry-run`. It runs the same checks as a real upload and lists
every file with the name it gets in the mission, but uploads nothing and creates no mission:

```bash
klein upload --project testProject --mission testMission --dry-run --recursive ./recordings
```

With `--no-verbose`, the dry run prints one tab-separated line per file instead of the table (`<action>`,
`<local path>`, `<name in mission>`), with the action being one of `upload`, `new-version`, `skip-same`, `skip-different` or
`skip-unchecked`. Backslashes, tabs and line breaks in paths are escaped as `\\`, `\t`, `\n` and `\r`, so every file
stays on one line.

A file whose name is already used in the mission is skipped, even if its content changed. The dry run compares
the content and marks those files as `skip, name taken by a different file`. A real upload makes the same comparison
afterwards: it lists such files as **NOT uploaded** and exits with code 1 (see [Exit Codes](#exit-codes)), so rename
the local file or upload it as a new version.

#### Uploading a New Version

With `--new-version`, a file whose content differs from the file of the same name in the mission becomes a
[new version](../files/files.md#file-versions) of it. Files with unchanged content are still skipped, so running the
same command again uploads nothing.

```bash
klein upload --project testProject --mission testMission --new-version data.mcap
```

The new version becomes the current one once Kleinkram has read it. A run before that still compares with the version
before. While a new version is uploading, further uploads of the file are refused.

::: tip Creating Missions on Upload
To create a mission automatically during upload if it doesn't already exist, use the `--create` flag. Note that the target project must already exist.

```bash
klein upload --create --project testProject --mission testMission *.bag
```

:::

The other options of `upload`:

| Option                      | Effect                                                                                                                                                                                                                                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--metadata <file>`         | A JSON or YAML file with the metadata of the mission, as `name: value` pairs, where each name is a [metadata field](#metadata-files) of the project. It is only used together with `--create`, when the mission is created; the metadata of an existing mission is not changed. To change it, use `klein mission update --metadata`. |
| `--meta`, `-M <key=value>`  | One metadata field of the mission, e.g. `--meta experiment_date=2023-02-12`. Repeat it for several fields. Like `--metadata`, only used with `--create`; it wins over the same field in `--metadata`.                                                                                                                                |
| `--ignore-missing-metadata` | With `--create`: create the mission even if `--metadata` lacks metadata the project requires. Without it, the upload stops before anything is created.                                                                                                                                                                               |
| `--fix-filenames`           | Upload files whose names Kleinkram does not accept under a fixed name, instead of failing. The local files are not renamed. See below.                                                                                                                                                                                               |
| `--new-version`             | Upload files whose content differs from the file of that name in the mission as a [new version](#uploading-a-new-version).                                                                                                                                                                                                           |
| `--skip`, `-s`              | Skip files that cannot be uploaded (unsupported type, bad name, directories) instead of failing, and upload the rest.                                                                                                                                                                                                                |
| `--workers`, `-j <n>`       | Number of files uploaded at once, 4 by default. Each file is sent in parts over up to 10 parallel connections.                                                                                                                                                                                                                       |

File names follow the [naming rules](../getting-started.md#naming-rules): the part before the extension is 3 to 50
characters of letters, digits, `.`, `_` and `-`, not starting with `.` or `-`, and the extension is lowercase. The CLI
checks them before it uploads anything and says what is wrong. With `--fix-filenames`, files are uploaded under a
valid name instead:

- every other character, and a leading `.` or `-`, is replaced by `_`
- the extension is lowercased: `REC.MCAP` becomes `REC.mcap`
- a name longer than 50 characters is cut to 40 characters followed by 10 characters of a hash of the original name
- a name shorter than 3 characters gets `_` and 4 characters of that hash appended: `a.bag` becomes `a_1fef.bag`

The hash keeps names that start the same apart, and the same file always gets the same name. Use `--dry-run` to see
the names before uploading.

```bash
# "run 1 (left).bag" is uploaded as "run_1__left_.bag"
klein upload --create --metadata mission.yaml --fix-filenames -p testProject -m testMission "run 1 (left).bag"
```

### Downloading Resources

Use the `download` command to retrieve files from a mission to your local machine.

```bash
klein download --project testProject --mission testMission --dest ./downloaded_data
```

::: tip Nested Directories
By default, all downloaded files are saved directly in the destination directory, flattening the project and mission structure. To preserve this structure and group files into `<dest>/<project-name>/<mission-name>` subdirectories, use the `--nested` flag.

```bash
klein download -p testProject -m testMission --dest ./downloaded_data --nested
```

:::

A file that already exists in the destination is kept if its hash matches. If it differs, it is skipped and the
command exits with code 1; pass `--overwrite` to replace it. See [Exit Codes](#exit-codes).
When the server has no hash for a file, an existing file of the same size is kept and counted as done; the summary
counts it as already present "(size only)", since its content was not compared. Pass `--overwrite` to download it
again.

Files with a recorded size of zero are fetched in one request to determine their actual size. Other files are fetched
in 8 MiB parts over parallel connections to the storage server, 8 by default. The connections
are shared by all files, including `--topics`, `--start-time` and `--end-time` downloads: a large file uses all of them,
small files are downloaded several at a time. Change the number with `--concurrency`; more connections help on links
with a long round trip or packet loss.

The CLI writes the download to a hidden `.<name>.<random>.part` file next to the destination. It renames the file
only after the transfer finishes and the MD5 matches the recorded hash, if available. A hash mismatch, an error or
Ctrl+C removes the temporary file and leaves any existing destination intact.

#### MCAP Attachments

`--attachments` also saves the attachments embedded in each `.mcap` into a folder `<name>_attachments` next to it, and
`--attachments-only` saves only that folder. Attachment names that contain slashes keep their folders
(`calibration/cam0.yaml`). Each attachment is read from the recording on its own through range requests, so
`--attachments-only` transfers none of the messages and cannot be combined with `--topics`, `--start-time` or
`--end-time`.

```bash
klein download -p testProject -m testMission --dest ./downloaded_data --attachments-only
```

An attachment is checked against the CRC stored in the recording before it replaces anything. One that is already
in the folder with the same size and CRC is skipped; a different file in its place is kept unless you pass
`--overwrite`. Two attachments with the same name are saved as `report.json` and `report (2).json`. Files that are not
`.mcap` have no attachments and only get a note.

`download` asks before it creates a missing destination directory and before it downloads files marked as `CORRUPTED`
(`--include-corrupt-files`). `--create-dirs` and `--allow-corrupt` answer the respective prompt with yes, and `--yes`
answers both.

### Verifying Resources

Use the `verify` command to double-check if your local files were successfully uploaded and processed by the Kleinkram backend.

```bash
klein verify --project testProject --mission testMission data.bag
```

By default, `verify` compares the size and then the MD5 hash of each file with the uploaded one. `--no-check-file-size`
and `--no-check-file-hash` skip the respective check; without the hash check, a large file is verified without being
read.

`verify` doesn't check the naming rules, so files uploaded under an older rule (e.g. `-dash.bag`) can still be
verified. It looks a file up under its local name first, and otherwise under the name `--fix-filenames` would give it.

It exits with code 0 only if every file is in the mission with the same size and hash, and with 1 otherwise (see
[Exit Codes](#exit-codes)). With `--no-verbose`, it prints the verified paths on stdout and every other file as
`<status>: <path>` on stderr, e.g. `hash mismatch: data.bag` or `missing: data.bag`.

### Managing Projects, Missions and Files

```bash
klein project create testProject --description "Data of the test robot"
klein project info testProject
klein project update testProject --name renamedProject --description "New description"
klein project delete renamedProject

klein mission create testMission --project testProject --metadata metadata.yaml
# a project can require metadata; add --ignore-missing-metadata to create the mission without it
klein mission info testMission --project testProject
klein mission update testMission --project testProject --metadata metadata.yaml
# set single fields without a file; --meta wins over the same field in --metadata
klein mission create testMission --project testProject --meta robot=anymal-d --meta experiment_date=2023-02-12
klein mission update testMission --project testProject -M experiment_date=2023-02-12
klein mission delete testMission --project testProject
```

`klein mission create` verifies the new mission with a read by its ID. If that check fails after creation, use
`klein mission info` to check whether the mission exists before retrying.

```bash
klein file info data.bag --project testProject --mission testMission
klein file delete data.bag other.bag --project testProject --mission testMission

# move or copy files into another mission, also of another project
klein file move data.bag --project testProject --mission testMission --to-project otherProject --to-mission otherMission
klein file copy data.bag other.bag -p testProject -m testMission --to-project otherProject --to-mission otherMission

# resolve a name conflict in the target mission with a new name
klein file copy data.bag -p testProject -m testMission --to-project otherProject --to-mission otherMission --rename data.bag=data_1.bag

# do not wait until the server copied the data
klein file copy data.bag -p testProject -m testMission --to-project otherProject --to-mission otherMission --no-wait
```

`klein file move` and `klein file copy` are all-or-nothing: if a file name is already taken in the target mission, the
command fails with the conflicting names and nothing is changed. The target mission must exist; create it first with
`klein mission create`. A copy keeps the originals and is made on the server, nothing is downloaded.

`klein file copy` waits until the server copied the data and exits with 1 if a copy failed. With `--no-wait` it exits as
soon as the server accepted the copies. Ctrl+C stops the waiting (exit code 130), not the copy. If the server cannot be
reached while waiting, the command fails with the ids of the copies; they continue on the server, so check them with
`klein file info` instead of copying again.

#### Metadata Files

A metadata file (`--metadata`) maps names to values, in JSON or YAML:

```yaml
robot: anymal-d
site: Zurich
experiment_date: 2023-02-12
```

`--meta name=value` (`-M`) sets one field on the command line, for `klein mission create`, `klein mission update` and
`klein upload --create`. Repeat it for several fields. Together with `--metadata`, it wins over the same field in the
file. A date field takes a date like `2023-02-12`. The `klein mission info` command displays dates in that format and
leaves empty numeric and date fields blank.

Field names match the project's **Metadata fields** in the web UI regardless of case. For example,
`--meta Robot=anymal` satisfies a required field named `robot`. A name the project does not have fails before
anything is changed:

```text
not a metadata field of this project: robto (fields: robot, site)
```

#### Project README

The README of a project is shown on its **Project info** tab. It is written in Markdown and can have up to 262,144 characters.

```bash
klein project readme set testProject README.md         # replaces the current one
./make_overview.sh | klein project readme set testProject -   # from stdin
klein project readme show testProject
klein project readme show testProject > README.md
klein project readme delete testProject
```

`show` renders the README in a terminal and prints the raw Markdown if the output is piped. It exits with code 1 if the
project has no README. `klein download` does not download the README of the project.

#### Mission README

A mission shows its file called `README.md` as its README, or the Markdown file or PDF marked as the README:

```bash
klein mission readme set testMission report.pdf --project testProject   # by file name or id
klein mission readme unset testMission --project testProject            # README.md again
```

`klein mission info` names the marked file under **README file**. The mark is removed when the file is deleted or moved
to another mission.

### Running a Python Script as an Action

Use `klein action run-script` to run a single `.py` file on a mission without building or pushing a Docker image. The
logs are streamed and the command exits non-zero if the run did not finish cleanly.

```bash
klein action run-script ./analyze.py -p testProject -m testMission

# lower the runtime budget to 10 minutes; --no-follow returns right after the action was submitted
klein action run-script ./analyze.py -p testProject -m testMission --timeout 10 --no-follow

# what the runner image ships; a script may not import anything else
klein action deps
```

See [Run a Single Python File](../actions/run-script.md) for the dependency set, the limits, and when to write a real
Docker action instead.

### Reporting from Inside an Action

`klein action warn`, `fail` and `info` only work from within a running Kleinkram action container, where Kleinkram provides the
credentials and the action id. Use them to tell the reader of the action what it found, rather than encoding it in the
exit code.

```bash
# the action still succeeds; it is shown as "DONE · 1 finding"
klein action warn "no /tf topic in this recording" --file run_1.bag --code MISSING_TF

# record an error without stopping the run
klein action fail "bag header is truncated" --file run_2.bag

# a note that leaves the action reading as clean
klein action info "checked 42 recordings"

# attach extra context as a JSON object (warn, fail and info)
klein action warn "clock jumps backwards" --file run_3.bag --details '{"jumps": 3, "max_jump_s": 0.4}'
```

See [Write Custom Action Templates](../actions/write-actions.md#raising-warnings) for the full description.

### Kleinkram Actions

Action templates, their executions and triggers are managed with the `template`, `execution` and `trigger` commands.
See [Use Kleinkram Actions](../actions/use-actions.md) for the concepts behind them.

```bash
# templates, given by name (latest version) or ID
klein template list                        # --all lists every version, not only the latest
klein template create my-action --description "Extracts metadata" --docker-image rslethz/action:extract-metadata-latest
klein template revisions my-action
klein template create-version my-action --cpu-memory 4
klein template change-owner my-action --project testProject  # or --group <group>, --personal
klein template change-visibility my-action everyone          # or owner
klein template delete my-action            # archived instead if it already has executions

# executions
klein execution launch my-action --project testProject --mission testMission
klein execution list --mission testMission --project testProject  # status shows e.g. "DONE (3 warnings)"
klein execution info <EXECUTION_ID>         # state, cause and number of findings
klein execution diagnostics <EXECUTION_ID>  # every warning and error the action reported
klein execution logs <EXECUTION_ID> --follow  # until DONE (exit 0), FAILED, UNPROCESSABLE or CANCELED (exit 1)
klein execution download <EXECUTION_ID> --output-dir ./artifacts --extract
klein execution cancel <EXECUTION_ID>      # stop a pending or running execution
klein execution delete <EXECUTION_ID>

# triggers
klein trigger create on-upload --template my-action --project testProject --mission testMission \
    --type FILE --file-patterns "*.bag" --file-events UPLOAD
klein trigger create nightly --template my-action -p testProject -m testMission --type TIME --cron "0 0 * * *"
klein trigger create from-ci --template my-action -p testProject -m testMission --type WEBHOOK
klein trigger create report-after-convert --template report -p testProject -m testMission \
    --type ACTION_COMPLETED --after-template convert --after-states DONE
klein trigger list --project testProject --mission testMission
klein trigger info <TRIGGER_UUID>
klein trigger update <TRIGGER_UUID> --type FILE --file-patterns "*.mcap" --file-events UPLOAD --file-events MOVE
klein trigger delete <TRIGGER_UUID>
```

`template create` and `create-version` take the resources of the action: `--cpu-cores`, `--cpu-memory` and
`--gpu-memory` (in GB, `-1` for no GPU), `--max-runtime` (in minutes), `--access-rights` (`0` read, `10` create,
`20` modify, `30` delete), and optionally `--command` and `--entrypoint`. `create-version` only changes the values you
pass.

A new template belongs to you and only you see it. `template create` takes `--owner-project` (a project you have Write
access to) or `--owner-group` (an access group you are a member of), each by ID or name, and `--visibility everyone` to
let every user see and run it. `template list` shows the owner and visibility of each template. See
[Template ownership](../access-control/action.md#template-ownership).

A file trigger takes one or more `--file-patterns` (globs on the file name) and `--file-events` (`UPLOAD`, `RENAME`,
`MOVE`, `DELETE`). A time trigger takes a `--cron` expression. An `ACTION_COMPLETED` trigger takes the
`--after-template` (ID or name; every version counts) whose actions start it when they finish, and one or more
`--after-states` (`DONE`, `FAILED`; `DONE` by default). `trigger update` needs `--type` whenever it changes these
values. See [Action Triggers](../actions/triggers.md).

`execution download` saves the artifacts as `<template>-<execution id>.tar.gz`, or under the name given with
`--filename`. `--extract` unpacks the archive into a folder of the same name without `.tar.gz`, next to it. If that
folder already exists, the command fails before downloading; `--overwrite` replaces the folder and everything in it.
The old folder stays until the new one is completely extracted.

## Supported File Types

The Kleinkram CLI supports uploading and verifying all standard file types. See the detailed [Files documentation](../files/files.md) for a comprehensive list of supported data formats and sizes.

## Deprecated Syntax

Earlier versions of the CLI were less consistent about which values are positional arguments and which are flags.
The old syntax still works but prints a warning, and it will be removed in version 1.0.0. Update your scripts as
follows:

| Deprecated                                                          | Replacement                                                      |
| ------------------------------------------------------------------- | ---------------------------------------------------------------- |
| `klein templates ...`, `klein executions ...`, `klein triggers ...` | `klein template ...`, `klein execution ...`, `klein trigger ...` |
| `klein list projects / missions / files ...`                        | `klein project list`, `klein mission list`, `klein file list`    |
| `klein project create/info/update/delete -p <project>`              | `klein project create/info/update/delete <project>`              |
| `klein project update ... --new-name <name>`                        | `klein project update ... --name <name>`                         |
| `klein mission create/info/update/delete -m <mission>`              | `klein mission create/info/update/delete <mission>`              |
| `klein file info/delete -f <file>`                                  | `klein file info/delete <file>`                                  |
| `--confirm` on `mission delete` / `file delete`                     | `--yes` / `-y`                                                   |
| `klein executions launch <template> <mission>`                      | `klein execution launch <template> -m <mission>`                 |
| `klein executions list --project-uuid / --mission-uuid`             | `klein execution list --project / --mission` (name or ID)        |
| `klein executions list --template-name`                             | `klein execution list --template` / `-t`                         |
| `klein executions download -f <filename>`                           | `klein execution download --filename <filename>`                 |
| `klein templates create --name <name>` / `-n`                       | `klein template create <name>`                                   |
| `klein templates create/create-version -m <gb>`                     | `klein template create/create-version --cpu-memory <gb>`         |
| `klein triggers create --name <name>` / `-n`                        | `klein trigger create <name>`                                    |
| `klein triggers create/update -y <type>`                            | `klein trigger create/update --type <type>`                      |
| `klein login -p <provider>`                                         | `klein login --oauth-provider <provider>`                        |
| `klein endpoint`, `klein endpoint <name>`                           | `klein host`, `klein host use <name>`                            |
| `klein endpoint <name> <api> <s3>`                                  | `klein login <url>`                                              |
| `klein verify --skip-hash`                                          | `klein verify --no-check-file-hash`                              |
| `--ignore-missing-tags` on `upload` / `mission create`              | `--ignore-missing-metadata`                                      |
| `required_tags` in the JSON of `klein --no-verbose project info`    | `required_metadata_types`                                        |

Deleting a project, template, execution or trigger without `--yes` in a non-interactive session still works for now
(with a warning) but will fail from version 1.0.0 on.

The Python SDK has deprecated names too. They emit a `DeprecationWarning` and are removed in version 1.0.0:

| Deprecated               | Replacement                       |
| ------------------------ | --------------------------------- |
| `Project.required_tags`  | `Project.required_metadata_types` |
| `verify(skip_hash=True)` | `verify(check_file_hash=False)`   |

## Additional Commands

For a full list of available commands and their sub-options, you can always use the standard `--help` flag:

```bash
klein --help
klein mission --help
klein mission info --help
```
