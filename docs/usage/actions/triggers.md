# Action Triggers

Action triggers allow you to automate the execution of your actions based on specific events or schedules. Besides the
web interface, you can manage triggers with `klein trigger` (see the [CLI Reference](../python/cli.md#kleinkram-actions))
and with the [Python SDK](../python/sdk.md#kleinkram-actions).

![Action Triggers Overview](../../assets/action_triggers_overview.png)

Kleinkram supports four types of triggers:

| Trigger Type (in the web app) | Description    | Example Use Case                                                          |
| ----------------------------- | -------------- | ------------------------------------------------------------------------- |
| Time Schedule (Cron)          | Schedule-based | Generate a report with summary statistics daily at midnight.              |
| Webhook                       | Event-based    | Run a verification action as soon as a new docker image version is pushed |
| File Watcher                  | Data-based     | Run a post-processing action as soon as a new file is uploaded            |
| After Another Action          | Pipeline       | Build a report once the conversion of the mission's recordings is done    |

Every trigger belongs to one action template and one mission: the action always runs on that mission, with the
access rights of the user who created the trigger. Creating or changing a trigger takes the rights needed to start its
template on the mission by hand, also with a personal API key. The user who created the trigger must also be able to
see the template, and for an _After another action_ trigger also the template it waits for. Once either is hidden from
them, the trigger starts no more actions and creates no failed execution either. Its actions that are already queued
fail with `TEMPLATE_ACCESS_LOST` only when the template they run is hidden; hiding the template an _After another
action_ trigger waits for lets them run. Deleting the mission deletes its triggers. The only exception is the
[automatic MCAP recovery](#automatic-mcap-recovery), which Kleinkram manages for a whole project.

## Time Schedule (Cron) Triggers

Cron triggers allow you to schedule actions to run periodically at fixed times or intervals. This is useful for regular maintenance tasks, nightly reports, or periodic data synchronization.

To set up a cron trigger:

1. On the **Triggers** tab of the **Actions** page, click **New trigger**.
2. Enter a name, pick the mission and the action template, and select **Time Schedule (Cron)** as the Trigger Type.
3. Enter a valid cron expression (e.g., `0 0 * * *` for daily at midnight).
4. Click **Create trigger**.

The action will now run automatically based on the scheduled cron expression.

::: tip Cron Syntax
Kleinkram uses standard cron syntax. You can use sites like [crontab.guru](https://crontab.guru/) to help generate expressions.
Schedules use the time zone of the server (usually UTC).
:::

## Webhook Triggers

Webhook triggers allow external systems to trigger Kleinkram actions via HTTP requests. This enables integration with CI/CD pipelines, external data sources, or other tools in your ecosystem.

To set up a webhook trigger:

1. On the **Triggers** tab of the **Actions** page, click **New trigger**.
2. Enter a name, pick the mission and the action template, and select **Webhook** as the Trigger Type.
3. Click **Create trigger**.

Kleinkram will generate a unique **Webhook URL** for this trigger. You can now send a `POST` request to this URL to trigger the action.

### Triggering the Webhook

Send a POST request to the webhook URL to trigger the action. The URL points at the Kleinkram API (not the web app) and has the form `<API_URL>/hooks/actions/<TRIGGER_UUID>`.

```bash
curl -X POST https://<your-kleinkram-api>/hooks/actions/<TRIGGER_UUID>
```

The request needs no authentication: anyone who knows the URL can start the action, so treat the URL like a password.
The action runs with the access rights of the user who created the trigger.

- A `GET` request to the same URL also starts the action.
- A `POST` body is optional. If you send one, it must be a JSON object of at most 100 KB. Kleinkram does not pass it on
  to the action container.
- `POST` and `GET` requests are each limited to 10 per minute per client IP address. Further requests are answered with `429 Too Many Requests`.
- The response contains the ID of the new execution (`actionUUID`), the template ID (`templateUUID`), its state and
  creation time.
- A trigger that was deleted, also together with its mission, answers `404 Not Found`.

## File Watcher Triggers

File watcher triggers allow you to automatically run an action when a file matching a pattern arrives in the trigger's
mission. This is perfect for processing pipelines, such as automatically converting new bag files or analyzing newly
uploaded images.

To set up a file watcher trigger:

1. On the **Triggers** tab of the **Actions** page, click **New trigger**.
2. Enter a name, pick the mission to watch and the action template, and select **File watcher** as the Trigger Type.
3. Enter one or more **glob patterns** (press Enter after each). A file only needs to match one of them.
4. Click **Create trigger**.

The action now runs on the trigger's mission whenever a matching file is uploaded to it, copied or moved into it, or
renamed within it. It also runs when a [new version](../files/files.md#file-versions) of a matching file becomes current,
unless an action uploaded that version, so an action that writes to the file it was started for does not start itself
again. Files in other missions do not start the trigger; create one trigger per mission you want to watch.
At least one pattern is required; use `*` to match every file.
The action gets the UUID of the file in `KLEINKRAM_FILE_UUID` (see
[Environment Variables](write-actions.md#environment-variables)).

### Glob Pattern Examples

Kleinkram flattens all uploaded files, meaning **filenames do not contain folders or slashes**. Therefore, your glob patterns should only match against the filename itself.

| Pattern             | Description                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------ |
| `*.bag`             | Matches any `.bag` file.                                                                               |
| `2026-*.yaml`       | Matches any `.yaml` file starting with `2026-`.                                                        |
| `*_processed.db3`   | Matches any `.db3` file ending in `_processed`.                                                        |
| `mission-10-?.mcap` | Matches files like `mission-10-A.mcap` or `mission-10-1.mcap` using the `?` single-character wildcard. |

::: tip
Patterns use [minimatch](https://github.com/isaacs/minimatch) syntax: `*` matches any character sequence, `?` a single
character, `{bag,mcap}` one of several alternatives and `[0-9]` one character from a set. Patterns also match files
whose name starts with a dot.
:::

## After Another Action

An _After another action_ trigger (type `ACTION_COMPLETED` in the API and the CLI) runs its action when another action
in the trigger's mission finishes. Chaining such triggers builds a pipeline: convert, then validate, then report.

To set one up:

1. On the **Triggers** tab of the **Actions** page, click **New trigger**.
2. Enter a name, pick the mission and the action template to run, and select **After another action** as the Trigger
   Type.
3. Under **After template**, pick the template whose actions start the trigger. Every version of that template counts,
   so the trigger keeps working when the template gets a new version.
4. Under **When it ends as**, pick **Done**, **Failed** or both. **Done** is the default.
5. Click **Create trigger**.

The trigger fires once the upstream action is completely finished, after its artifacts are uploaded. Only actions in
the trigger's mission start it, however they were started: by hand, through the API or by another trigger.

- The follow-up action gets the UUID of the action it ran after in `KLEINKRAM_UPSTREAM_ACTION_UUID`, and the
  `KLEINKRAM_FILE_UUID` of that action if it had one and the file is still in the mission (see
  [Environment Variables](write-actions.md#environment-variables)). The action's API key can read actions of its
  mission, so it can download the upstream action's artifacts with `kleinkram.download_artifact`.
- The action details page links to the upstream action next to **Triggered by**.
- Canceled actions, and actions that never ran because no worker could take them (_Unprocessable_), start no
  follow-up.
- Pipelines may form a cycle, for example an action that starts itself again when it fails. Kleinkram stops a chain
  after 10 actions started by completion triggers one after another: the tenth starts no further actions.

## Automatic MCAP Recovery

When an `.mcap` file is marked [_Corrupted_](../files/files.md#file-states), for example because the recording was cut
off, Kleinkram can start the `recover-mcap` system action on it. The action runs `mcap doctor` and `mcap recover`, and
uploads what it could read as a [new version](../files/files.md#file-versions) of the same file. If the recovered
version can be read, it becomes current. The corrupted version stays in the **Versions** tab and is marked
[**Keep forever**](../files/files.md#file-versions), so the original recording is never deleted automatically. Delete
it by hand once you no longer need it.

- The recovery is on by default. Turn it off with **Recover corrupted MCAP files** on the **Settings** tab when creating or
  editing a project.
- It runs with the access rights of whoever created the project, or of whoever turned the setting on.
- Only the current version of a file starts it, and versions an action uploaded never do, so a recovery that produces
  another broken file does not run again by itself.
- On the page of a corrupted `.mcap` file, **Try to recover** starts the same action by hand, also in projects with the
  automatic recovery turned off. This needs write access to the file.

The recovery is not listed on the **Triggers** tab and cannot be changed there.
