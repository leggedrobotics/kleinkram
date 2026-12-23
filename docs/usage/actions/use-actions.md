# Use Kleinkram Actions

Kleinkram Actions are powerful tools that allow you to process, verify, and analyze your data directly within your
Kleinkram instance using hosted action runners. Kleinkram Actions can automate tasks such as data validation, format
conversion, and metadata extraction.

::: tip Core Concepts of Kleinkram Actions

- **Action template**: This is the _definition_ or _blueprint_ of an action. It includes the Docker image to run, the
  default command, resource limits (CPU/Memory), and access rights. You create a template once and can reuse it many
  times. [-> Learn more](use-actions#action-templates).
- **Action Execution**: This is a specific _instance_ of an action running on a specific mission scope. When you
  click the "Play" button on a template, you create an execution. Each execution has its own logs, status, and output
  artifacts. [-> Learn more](use-actions#action-execution).
- **Action trigger**: Action triggers allow you to automate the execution of your actions based on specific events or schedules. [-> Learn more](triggers.md).

:::

## Launch Actions via Web Interface

Actions can be configured and launched directly within the Kleinkram web interface. For that you must navigate to the
"Actions" page in the main menu.

In the "Templates" tab, you will see a list of available [Action Templates](#action-templates). To launch an
action, click **Run** in its row. This opens a side panel where you select the mission the action runs on; then click
**Run action**.

![Launch Kleinkram Actions](../../assets/launch_action.png)

### Run an action on several missions

1. On the **Missions** tab of a project, select the missions.
2. Click **Run action** in the selection bar. The side panel lists the selected missions as the execution scope; remove
   any you want to leave out.
3. Pick the action template under **Action**, check its configuration, and click **Run on N missions**.
4. Confirm. Kleinkram starts one run per mission, all with the same template, and opens the "Executions" tab.

You need the rights to run the template on every selected mission (see below); otherwise no run starts.

Actions are executed within the context of a specific mission or project. The action will have access to all files
within that mission. It has no access to files of other missions, not even of missions in the same project.

Actions are queued and executed on hosted action runners within your Kleinkram instance. You can monitor the progress of
your actions in the "Executions" tab.

## Action Templates

Action Templates define the behavior of an action, including the Docker image to use, resource limits, and default
entrypoint/command. You can create your own custom action templates or use the provided example actions.

::: tip How to Create Custom Action Templates
Please refer to the [Writing Custom Actions](write-actions.md) guide for detailed instructions on creating your own
action templates. To try out the Kleinkram Actions system, register one of the
[example action images](examples.md) as a template. Every instance already has the `script-runner` template, which
runs a single Python file (see [Run a Script](run-script.md)).
:::

::: info Who Can Launch an Action
Launching an action counts as a write operation, so you need at least `Write` access to the mission, even for a
template that only asks for `Read`. A template that asks for more (e.g. `Delete`) needs that level instead. See
[Access Control for Actions](../access-control/action.md).
:::

### Version Control for Action Templates

Action Templates are version-controlled. When you create or modify an action template, a new version is created. This
allows you to track changes over time and revert to previous versions if needed. Each execution of an action is tied to
a specific version of the template, ensuring consistency and reproducibility.

Every template has an owner: you, an access group or a project. Its maintainers (you, the members of the group, or
the users with Write on the project) and administrators can save new versions of it, change its owner or visibility,
or delete it. A new template belongs to you and only you see it until you give it to a group or project or make it
visible to everyone. Set both when you create the template, or later with "Change owner" and "Change visibility" in
its menu. A template visible to everyone that belongs to a project you cannot read shows "Private project" as its owner.
If you want to change a template you do not maintain, save your changes as a new template with its own name.
See [Access Control for Actions](../access-control/action.md#action-template).

Deleting a template removes it if it never ran. A template with executions is archived instead, so the executions keep
their template. A template that a [trigger](triggers.md) still runs can't be deleted or archived: delete the trigger or
change it to another template first.

::: tip
We recommend using version tags while specifying Docker images in your action templates. This ensures that your actions
are always reproducible and not affected by changes in the `latest` image. E.g., use `python:3.10-slim` instead of
`python:latest`.
:::

Versions of an action template can be viewed by clicking on the version icon next to the action name in the action
template list:

![Action Versions](../../assets/action_versions.png)

### Automating Actions using Action Triggers

You can automate action execution using Triggers. Triggers can schedule actions (Cron), run them on external events (Webhook), or react to file uploads (File Pattern). Learn more in the [Action Triggers](triggers.md) guide.

## Action Execution

Actions are executed as isolated docker containers on hosted action runners. When you launch an action, the following
steps occur behind the scenes:

1. The action is queued for execution.
2. When a runner is available, the action starts executing. During execution:
    - The specified Docker image is pulled, unless the runner already has the image the registry holds under that tag.
      If the registry cannot be reached, the runner uses its local copy.
    - The action's container is started with the defined resource limits (CPU, Memory).
    - The action's entrypoint/command is executed.
3. Any output files placed in `/out` are saved as artifacts.
4. The action's state is updated based on the exit code of the container, and its severity from the exit code together
   with anything the action reported while it ran
   ([-> Action Outcome](/usage/actions/write-actions#action-outcome)).
5. Logs, findings and artifacts are made available for download.

### Reading the Result

An execution carries a state and a severity, and they answer different questions. The state says whether the run
reached the end; the severity says what it found on the way.

An action that completes its work but notices something worth flagging shows up in amber as **DONE · 3 findings**, not
in red. Open the execution to see a **What this action reported** panel listing every finding, grouped by message, with
the file each one is about.

A failed execution also says who is responsible. **FAILED · system** means Kleinkram could not run the action — a
runner restart or an infrastructure problem — and is safe to run again. A plain **FAILED** points at the action or its
template.

Action authors raise these findings with `klein action warn`; see
[Raising Warnings](/usage/actions/write-actions#raising-warnings).

### Artifacts and Output Files

Actions can generate output files, such as reports, converted data, or logs. These files are stored as "Artifacts" and
can be downloaded from the action execution page.

::: tip Artifact Retention Policy
Artifacts are kept for 3 months (90 days) before being automatically deleted by the system.
:::

### Audit Logs

Every action has an audit log with one entry per request the action makes to the Kleinkram API with its API key,
whether the key is sent as the `x-api-key` header or by the CLI and SDK. Each entry holds the method and the path; a
download the action was allowed to make also records the size of the file version it downloaded. Audit logs provide transparency and help with debugging.

![Action Audit Logs](../../assets/action-audit-logs.png)
