# Python SDK Reference

Installing `kleinkram` using `pip` installs both the CLI and a Python package. The `kleinkram` Python package provides programmatic access to Kleinkram, mirroring most of the CLI's capabilities.

::: tip Summary

| Task                      | Functions                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------- |
| Find data                 | `list_projects`, `list_missions`, `list_files`, `get_project`, `get_mission`, `get_file`          |
| Move data                 | `upload`, `download` (also [part of an `.mcap`](#downloading-part-of-a-recording)), `verify`      |
| Create, change and delete | `create_project`, `create_mission`, `update_project`, `update_mission`, `delete_*`                |
| Actions                   | `*_template*`, `launch_execution`, `run_script`, `*_execution`, `download_artifact`, `*_trigger*` |
| Inside an action          | `warn`, `fail`, `info`, `list_diagnostics`                                                        |

Every function is imported from `kleinkram` and accepts an optional `client=` keyword argument (see below).
:::

## Authentication

The SDK uses the login of the CLI. Log in once on the machine:

```bash
klein login https://datasets.example.org
```

The SDK then reads the saved credentials and the active server from `~/.kleinkram.json`, and refreshes the login
when it expires. See [Authentication](./setup.md#authentication) for headless machines and other providers, and
[Servers](./setup.md#servers) to talk to another Kleinkram instance. Inside a Kleinkram
action, the SDK is already authenticated, like the CLI.

The environment variables `KLEINKRAM_API_ENDPOINT`, `KLEINKRAM_S3_ENDPOINT` and `KLEINKRAM_API_KEY` win over the
saved config, for the current process only (see [API keys for scripts and CI](./setup.md#authentication)).

`list_api_keys()`, `create_api_key()` and `revoke_api_key()` manage your personal API keys (see
[API Keys](../access-control/api-keys.md)). They need a regular login, not an API key:

```python
created = kleinkram.create_api_key(
    "nightly export", project_ids=["..."], permission="read", expires_in_days=90
)
print(created.key)  # shown only once
for key in kleinkram.list_api_keys():
    print(key.name, key.summary)
kleinkram.revoke_api_key(created.api_key.id)
```

If you are not logged in, every call raises `kleinkram.errors.NotAuthenticated`.

A project, mission, file, template, execution or trigger that does not exist, or that you cannot access, raises a
subclass of `kleinkram.errors.NotFound`: `ProjectNotFound`, `MissionNotFound`, `FileNotFound`, `TemplateNotFound`,
`ExecutionNotFound` or `TriggerNotFound`. Its message names what was looked up, e.g.
`No mission 'run 1' in project 'robot'.` Listing files or missions below a project or mission that does not exist
raises `ProjectNotFound` or `MissionNotFound` for that part.

Errors the server reported derive from `kleinkram.errors.KleinkramError`. Their `request_id` is the ID of the failed
request, which identifies it in the server's logs; `str(exc)` ends with `(Request ID: …)`. Other failed requests raise
`httpx.HTTPStatusError`. `kleinkram.errors.get_request_id(exc)` returns the request ID of either, also of an exception
they caused, or `None`. Quote the ID when you report a problem:

```python
import kleinkram
from kleinkram.errors import get_request_id

try:
    kleinkram.update_file(file_id, new_name="run_2.mcap")
except Exception as exc:
    print(f"failed: {exc}, request ID: {get_request_id(exc)}")
    raise
```

### Reusing a Client

Each call creates and closes its own HTTP client unless you pass one. Clients supplied through `client=` stay open
for the caller to reuse and close. To make many calls, use one client as a context manager so the connection and
the login are reused:

```python
import kleinkram
from kleinkram.api.client import AuthenticatedClient

with AuthenticatedClient() as client:
    for mission in kleinkram.list_missions(project_names=["testProject"], client=client):
        files = kleinkram.list_files(mission_ids=[mission.id], client=client)
```

If a second Ctrl+C stops waiting for transfer cleanup, the SDK keeps its own client open until the background
workers finish, then closes it.

`AuthenticatedClient(config_path=...)` reads the endpoint and credentials from another file than `~/.kleinkram.json`.

## Core Usage

You can import all available functions directly from the `kleinkram` package.

```python
import kleinkram
```

### Listing Resources

Retrieve lists of your projects, missions, and files based on specific query parameters.

```python
# List all projects matching a name pattern
projects = kleinkram.list_projects(project_names=["testProject"])

# List missions within specific projects
missions = kleinkram.list_missions(
    project_names=["testProject"],
    mission_names=["testMission"]
)

# List files within specific missions
files = kleinkram.list_files(
    project_names=["testProject"],
    mission_names=["testMission"],
    file_names=["*.bag"]
)

# List the action triggers of a mission
triggers = kleinkram.list_triggers(mission_uuid="...")
```

Missions and files carry their recording time as timezone-aware UTC `datetime`s, `None` when unknown:

| Attribute                          | Of            | Meaning                                                                                     |
| ---------------------------------- | ------------- | ------------------------------------------------------------------------------------------- |
| `recording_start`, `recording_end` | Mission, File | First and last message time; for a mission, over the current versions of its files.         |
| `duration_seconds`                 | File          | Length of the recording; also known for a recording in simulation time, which has no start. |
| `uploaded_at`                      | File          | When the current version was uploaded.                                                      |
| `created_at`                       | Mission, File | When the mission was created, or the first version of the file was uploaded.                |
| `date`                             | File          | Deprecated: `recording_start` if known, `uploaded_at` otherwise.                            |

The value of a `DATE` metadata field is a date without a time, e.g. `mission.metadata["experiment_date"].value` is
`"2023-02-12"`.

### Downloading Part of a Recording

`download` takes the same MCAP filters as the CLI. Passing any of them fetches
only the selected messages (or, for compressed chunks, the chunks holding them)
and skips files that are not `.mcap`. `start_time` is inclusive, `end_time`
exclusive.

```python
kleinkram.download(
    file_ids=["38d7e53e-64d6-434e-a21a-f02017dc6290"],
    dest="./slice",
    topics=["/imu/data_raw"],
    start_time=1789718908373212789,   # nanoseconds, as in MCAP log times
    end_time=1789718918373212789,
)
```

See [Partial Download](../files/partial-download.md) for what actually saves
bandwidth.

### Downloading MCAP Attachments

`attachments=True` also saves the attachments embedded in each `.mcap` into a
folder `<name>_attachments` next to it; `attachments_only=True` saves only that
folder and cannot be combined with `topics`, `start_time` or `end_time`.

```python
result = kleinkram.download(
    mission_ids=["5bd4ab3a-77a4-4e1c-a0f4-5b1e2b7c9d10"],
    dest="./reports",
    attachments_only=True,
)
result.attachments_saved, result.attachments_present, result.attachments_not_done
```

### Inspecting a Recording Without Downloading It

`inspect_file` reads the header and summary section of a remote `.mcap` through
range requests and returns a `McapInfo`.

```python
info = kleinkram.inspect_file("38d7e53e-64d6-434e-a21a-f02017dc6290")

info.start_time, info.end_time      # nanoseconds, as `download` takes them
info.message_count
for topic in info.topics:
    print(topic.name, topic.message_type, topic.message_count, topic.frequency)
    topic.first_seen, topic.last_seen   # nanoseconds, the topic's own span
    topic.chunk_count                   # chunks that hold the topic
    topic.coverage                      # [(start, end), ...] where it has data

info.schemas                        # message definitions
info.attachments                    # name, media type, size
info.compression                    # chunk count per compression
```

`frequency` is the message count over the topic's own span, not over the whole
recording. It is `None` for a single message and, in a file of five or more
chunks, for a topic found in fewer than five (a one-shot topic such as
`/tf_static`). `first_seen`, `last_seen`, `chunk_count` and
`coverage` come from the chunk index, at chunk resolution, and are all `None`
when any chunk lacks a message index.

Pass `metadata=True` to also read the metadata records. Only `.mcap` files can
be inspected; other types raise `FileTypeNotSupported`. A file without a
readable summary section (never closed, not an MCAP, or with a summary that
fails its checksum) raises `kleinkram.McapSummaryUnavailable`.

### Getting Resources by ID

If you already know the unique identifier for a resource, you can fetch it directly.

```python
project = kleinkram.get_project(project_id="...")
mission = kleinkram.get_mission(mission_id="...")
file = kleinkram.get_file(file_id="...")
trigger = kleinkram.get_trigger("...")
```

`get_trigger` returns the trigger's full configuration, so it needs `Read`
access on the trigger's mission — or you have to have created the trigger
yourself. See [Action and Action Template](../access-control/action.md) for the
access rules, in particular the caveat on webhook trigger uuids.

### Creating Resources

Programmatically set up your workspace by creating new projects and missions. Names must follow the [naming rules](../getting-started.md#naming-rules).

```python
# Create a new project, returns its id
project_id = kleinkram.create_project(
    project_name="new-project",
    description="My new project description"
)

# Create a mission within a specific project
kleinkram.create_mission(
    mission_name="new-mission",
    project_id="...",
    metadata={"sensor": "lidar"}
)
```

The keys of `metadata` are names of metadata fields of the project, matched ignoring case. A name the project has no
field for raises `InvalidMissionMetadata`.

### File Transfer (Upload/Download)

Transfer data locally via Python scripts.

```python
# Upload files to a specific mission
kleinkram.upload(
    project_name="testProject",
    mission_name="testMission",
    files=["data.bag", "metadata.yaml"],
    create=True  # Automatically create the mission if it doesn't exist
)

# Download files from a specific mission
# Note: The destination directory (`dest`) must already exist before downloading.
kleinkram.download(
    project_name="testProject",
    mission_name="testMission",
    dest="./downloaded_data",
    nested=True # Organizes files into dest/project-name/mission-name subdirectories
)
```

`download` fetches each file in parts over `concurrency` parallel connections (8 by default), shared by all files; see
[Downloading Resources](./cli.md#downloading-resources).

`upload` sends `workers` files at once (4 by default), like `klein upload --workers`.

A file whose name is taken in the mission is skipped. Pass `new_version=True` to upload it as a
[new version](../files/files.md#file-versions) if its content changed:

```python
kleinkram.upload(project_name="testProject", mission_name="testMission", files=["data.bag"], new_version=True)
```

### Verifying Files

Compare local files with the files of a mission. `files` takes the paths of the local files, as strings or
`pathlib.Path` objects.

```python
from pathlib import Path

# Verify if files were successfully uploaded and processed
status = kleinkram.verify(
    project_name="testProject",
    mission_name="testMission",
    files=["data.bag", Path("logs") / "run.mcap"]
)
```

### Checking the Result of a Transfer

Like the CLI, `upload`, `download` and `verify` handle every file and report problems per file instead of raising on
the first one. Check what they return:

```python
from kleinkram.api.file_transfer import DOWNLOAD_STATES_NOT_DONE
from kleinkram.models import FileVerificationStatus

result = kleinkram.upload(project_name="testProject", mission_name="testMission", files=["data.bag"])
# conflicts: the name is taken in the mission by a file with different content
# unchecked: the name is taken, and the content could not be compared yet
not_uploaded = result.failed + len(result.conflicts) + len(result.unchecked)

result = kleinkram.download(project_name="testProject", mission_name="testMission", dest="./data")
# skipped files, e.g. a local file with the same name but different content, count as not downloaded
not_downloaded = result.failed + sum(result.state_counts.get(s, 0) for s in DOWNLOAD_STATES_NOT_DONE)

status = kleinkram.verify(project_name="testProject", mission_name="testMission", files=["data.bag"])
not_verified = [path for path, s in status.items() if s != FileVerificationStatus.UPLOADED]
```

These are the same checks that decide the [exit code](./cli.md#exit-codes) of the CLI.

`verify` returns a status per local file: `uploaded`, `uploading`, `computing hash`, `missing`, `hash mismatch`,
`size mismatch` or `unknown`. It compares the MD5 hash of each file (`check_file_hash=True`, the default); pass
`check_file_size=True` to also compare the size, which is checked first, or `check_file_hash=False` to skip reading the
local files. `skip_hash=True` still works but is deprecated. On Ctrl+C, `upload` and `download` raise `KeyboardInterrupt`;
`kleinkram.errors.get_transfer_result(exc)` returns what finished before.

### Updating Resources

Modify the metadata and descriptions of existing resources.

```python
# Read, replace or delete the README of a project (Markdown); None if it has none
readme = kleinkram.get_project_readme(project_id="...")
kleinkram.update_project_readme(project_id="...", content="# Alpine field tests")
kleinkram.delete_project_readme(project_id="...")

# Show a Markdown file or PDF of a mission as its README; None shows its README.md again
kleinkram.set_mission_readme_file(mission_id="...", file_id="...")
kleinkram.set_mission_readme_file(mission_id="...", file_id=None)

# Update a project's description, or rename it
kleinkram.update_project(project_id="...", description="Updated Description")
kleinkram.update_project(project_id="...", new_name="renamed-project")

# Update a mission's metadata
kleinkram.update_mission(mission_id="...", metadata={"status": "completed"})

# Rename a file
kleinkram.update_file(file_id="...", new_name="run_2.bag")
```

`update_file` only changes the arguments you pass; everything else stays as it is. It does not re-process the file:
the stored content and the extracted topics stay unchanged. Its `date` argument is deprecated and ignored by the
server: a file's recording time comes from its content. For a date that the files do not carry, e.g. of a recording in
simulation time, use a `DATE` metadata field of the mission (`metadata={"experiment_date": "2023-02-12"}`). To move files to another mission, use `move_files` (see
below).

### Moving and Copying Files

Move or copy files into another mission, also of another project. Both are all-or-nothing: on a name conflict in the
target mission the call raises and nothing changes. Use `renames` to give files a new name in the target mission.

```python
# move files; they leave their current mission
kleinkram.move_files(file_ids=["..."], mission_id="...")

# copy files; the originals stay and the ids of the copies are returned
copies = kleinkram.copy_files(file_ids=["...", "..."], mission_id="...", renames={"<file id>": "data_1.bag"})

# do not wait until the server copied the data
copies = kleinkram.copy_files(file_ids=["..."], mission_id="...", wait=False)
```

The server copies the data in the background. `copy_files` waits for it and returns once every copy is `OK`:

- `kleinkram.FileCopyError` is raised if some copies failed, after all others finished. `file_ids` has the ids of all
  copies, `failed` maps the ids of the failed ones to the reason.
- `kleinkram.FileCopyStatusUnknown` is raised if the server cannot be asked for the states. The copies continue on the
  server; check the files in `file_ids` later instead of copying again.
- Ctrl+C stops the waiting, not the copies. Their ids are available via `kleinkram.errors.get_transfer_result(exc)`.

With `wait=False` the copies can still be `UPLOADING` when the call returns.

### Kleinkram Actions

The SDK covers the same action workflows as the `template`, `execution` and `trigger` commands of the CLI. Templates
can be given by ID or, where noted, by name.

```python
import kleinkram

# templates
templates = kleinkram.list_templates()                   # latest version of each; latest_only=False for all
template = kleinkram.get_template(template_id="...")
revisions = kleinkram.get_template_revisions(template_id="...")

template_id = kleinkram.create_template(
    name="my-action",
    description="Extracts metadata",
    docker_image="rslethz/action:extract-metadata-latest",
    cpu_cores=1,
    cpu_memory_gb=2,
    gpu_memory_gb=-1,          # -1: no GPU
    max_runtime_minutes=60,
    access_rights=0,           # 0 read, 10 create, 20 modify, 30 delete
)
new_version_id = kleinkram.create_template_version(template_id, cpu_memory_gb=4)  # only the values you pass change
archived = kleinkram.delete_template(template_id)  # True if it was archived because it has executions

# executions; the template can be a name or an ID
execution_id = kleinkram.launch_execution("my-action", project_name="testProject", mission_name="testMission")
execution = kleinkram.get_execution(execution_id)
executions = kleinkram.list_executions(mission_uuid="...")      # also project_uuid=, template_name=
path = kleinkram.download_artifact(execution_id, output_dir="./artifacts", extract=True)  # overwrite=True replaces the folder
kleinkram.delete_execution(execution_id)

# run a single Python file, see "Run a Single Python File"
execution_id = kleinkram.run_script("./analyze.py", project_name="testProject", mission_name="testMission")
```

`launch_execution` and `run_script` take the mission as `mission_id=`, or as `mission_name=` together with
`project_name=` or `project_id=`.

Triggers take a configuration object that matches their type:

```python
import kleinkram
from kleinkram.models import (
    ActionCompletedConfig,
    CompletionState,
    FileConfig,
    FileTriggerEvent,
    TimeConfig,
    TriggerType,
    WebhookConfig,
)

trigger_id = kleinkram.create_trigger(
    "on-upload",
    template_uuid="...",
    mission_uuid="...",
    type_=TriggerType.FILE,
    config=FileConfig(patterns=("*.bag",), event=(FileTriggerEvent.UPLOAD,)),
)
# other types: TriggerType.TIME with TimeConfig(cron="0 0 * * *"), TriggerType.WEBHOOK with WebhookConfig(),
# TriggerType.ACTION_COMPLETED with ActionCompletedConfig(upstream_template_uuid=..., states=(CompletionState.DONE,))

# to change the configuration, pass both type_ and config
kleinkram.update_trigger(
    trigger_id,
    type_=TriggerType.FILE,
    config=FileConfig(patterns=("*.mcap",), event=(FileTriggerEvent.UPLOAD,)),
)
kleinkram.delete_trigger(trigger_id)
```

### Reporting from Inside an Action

When your code runs inside a Kleinkram action, it can report what it found. Warnings do not fail the action: the run
still completes, and is shown as done with warnings.

```python
import kleinkram

for bag in bags:
    if "/tf" not in bag.topics:
        kleinkram.warn("no /tf topic in this recording", file=bag.name, code="MISSING_TF")

# record an error without stopping the run; exit non-zero to fail the action itself
kleinkram.fail("bag header is truncated", file="run_2.bag")

# a note that leaves the action reading as clean
kleinkram.info("checked 42 recordings")
```

These read `KLEINKRAM_ACTION_UUID` from the environment, so they raise `NotInsideAction` when called outside an action
container. Pass `execution_id=` explicitly if you need to target a specific run.

Read them back with `kleinkram.list_diagnostics(execution_id)`.

### Deleting Resources

Clean up your workspace by programmatically deleting files, missions, or projects.

```python
# Delete a single file
kleinkram.delete_file(file_id="...")

# Delete multiple files simultaneously
kleinkram.delete_files(file_ids=["id_1", "id_2"])

# Delete an entire mission
kleinkram.delete_mission(mission_id="...")

# Delete an entire project
kleinkram.delete_project(project_id="...")
```
