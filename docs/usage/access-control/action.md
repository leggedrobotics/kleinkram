# Action and Action Template

## Action

The valid operations that can be performed on an action are:

| **Operation** | **Description**              | **Access Level**                                                                   |
| ------------- | ---------------------------- | ---------------------------------------------------------------------------------- |
| view          | View an existing Action      | <Read />                                                                           |
| launch        | Launch an Action             | <Write hint="Or the template's access rights, if those are higher (e.g. Delete)"/> |
| stop          | Stop a queued/running Action | <Write hint="Or the template's access rights, if those are higher (e.g. Delete)"/> |
| delete        | Delete a finished Action     | <Delete /> <Creator hint="While they can still launch it"/>                        |

Whoever could launch an action can also stop it. The creator of a finished action can delete it while they hold the
rights it takes to launch it.

Running an action counts as a write operation on the mission, so launching one needs at least <Write/> on the
mission, even when the template only asks for <Read/>.

A template's access rights are the rights of the API key the action container gets. They can raise what you need to
launch the action but never lower it: a template that asks for <Delete/> can only be launched by someone who holds
<Delete/> on the mission. This way nobody can hand an action more rights than they hold themselves.

The check runs twice: when you submit the action, and again when a worker starts it. If you lose access while the
action is still queued, it fails with `MISSION_ACCESS_LOST` instead of running. If an administrator disables you,
your queued actions fail with `CREATOR_DISABLED`.

### Example

**Scenario**: A custom action "Convert to TUM Format" reads the raw recordings of a mission and uploads the converted
files to it. Its template asks for `Write` access.

- **Researchers** in the project have `Write` access, so they can launch the conversion.
- **External reviewers** only have `Read` access. They can see the action, its logs and its artifacts, but they cannot
  launch it.
- **Restricted Action**: An experimental "Delete Outliers" action asks for `Delete` access, so only users who already
  hold `Delete` on the mission can launch it.

## Action Template

Every template has an **owner** and a **visibility**, shared by all of its versions.

- The **owner** is an access group or a project. Its **maintainers** are the members of the owning group, or the users
  with <Write/> on the owning project. A template you create belongs to you: its owner is your personal group, so you
  are its only maintainer.
- The **visibility** is either _Owner only_ or _Everyone_. An _Owner only_ template is seen and run by the members of
  the owning group, or by everyone with any access to the owning project (<Read/> is enough). An _Everyone_ template is
  seen and run by every user. New templates start as _Owner only_.

Administrators see and maintain every template. Platform templates such as `script-runner` are owned by Kleinkram,
visible to everyone, and cannot be changed or deleted through the API.

The valid operations that can be performed on an action template are:

| **Operation**     | **Description**                                         | **Access Level**                                |
| ----------------- | ------------------------------------------------------- | ----------------------------------------------- |
| view and run      | See the template and launch actions or triggers from it | Everyone, or the owner's users (see visibility) |
| create            | Create a new Action Template                            | <Create />                                      |
| new version       | Save a new version of an Action Template                | Maintainer or administrator                     |
| change owner      | Move all versions to another group or project           | Maintainer of the template and of the new owner |
| change visibility | Switch between _Owner only_ and _Everyone_              | Maintainer or administrator                     |
| delete            | Delete (or archive, if it has run) all of its versions  | Maintainer or administrator                     |

When you create a template you can give it to a group you are a member of or a project you have <Write/> on.
Personal groups of other users and the public group cannot own templates. To run a changed copy of a template you do
not maintain, save it as a new template under a new name.

If the owning group or project is deleted, only administrators maintain the template until one of them gives it a new
owner. An _Everyone_ template keeps running for every user meanwhile; an _Owner only_ template is then seen by
administrators only.

A template hidden from a user stops working for them everywhere: they cannot launch it, their queued actions fail with
`TEMPLATE_ACCESS_LOST`, and their triggers that use it stop starting actions without recording a failure. Before switching a template to _Owner only_, check its triggers.

### Template ownership

**Scenario**: The perception team keeps its preprocessing actions in the project `Perception`.

- A researcher creates the template `undistort-images` and sets its owner to the project `Perception`. Everyone with
  <Write/> on the project can now save new versions of it, and anyone who can read the project can run it.
- A student with <Read/> on the project can run the template but cannot change it. To experiment, they copy it under a
  new name, which becomes their own personal template.
- The team later sets the visibility to _Everyone_ so that other groups can run it. Only the team still maintains it.

## Action Trigger

Triggers hang off a mission, so their access level is the access level you hold
on that mission. A trigger launches actions as its creator, so creating one
needs the same <Write /> access as launching an action. The valid operations
are:

| **Operation** | **Description**                | **Access Level**                                   |
| ------------- | ------------------------------ | -------------------------------------------------- |
| view          | View a single Trigger          | <Read />                                           |
| list          | List the Triggers of a Mission | <Read />                                           |
| create        | Create a new Trigger           | <Write />                                          |
| update        | Change an existing Trigger     | <Creator hint="While they hold Write"/>            |
| delete        | Delete a Trigger               | <Delete /> <Creator hint="While they hold Write"/> |

Only the creator of a trigger can change it, because it launches actions as them. Moving a trigger to another mission
also needs <Write/> there. Changing its template, type, configuration or mission needs a template you can see and run,
as when creating it; renaming it does not. Once they lose <Write/> on the
mission, its actions fail; anyone with <Delete/> on the mission can then delete the trigger.

Listing triggers without naming a mission returns every trigger in a mission you can read. Admins see all of them.

### API Keys

The action container gets its key in `KLEINKRAM_API_KEY`. The key only works while the action runs: it is revoked
when the action ends, and it never outlives the action's runtime limit by more than one hour.

An action key looks like `kka_` followed by 36 letters and digits, the last six of which are a checksum. Kleinkram
stores only a SHA-256 hash of the key, so nobody can read it back from the database, and your profile lists each key by
its prefix and last four characters (`kka_…a1b2`). Treat the value as an opaque string: do not parse it or check its
length in your action.

Secret scanners can find leaked keys with this regular expression; it also matches
[personal API keys](./api-keys.md) (`kkp_`):

```text
kk[ap]_[0-9A-Za-z]{36}
```

The queue consumer masks the action's own key, and every other string that matches this pattern, in the action logs.

An action key never acts as an admin, even for an action an admin launched, because the action runs an image its
creator may not have written. The key reaches the action's mission with its own rights level, and otherwise only what
the creator's access groups reach: it sees and runs the templates those groups can use, and lists such as actions and
topics show what those groups can read, plus the key's mission.

An API key is scoped to exactly one mission and carries its own rights level. On
trigger endpoints that scope is the ceiling, and nothing widens it:

- Having **created** the trigger does not let a key read it from outside the
  key's mission.
- Being an **admin** does not either — a key is never an admin.
- Passing a different `missionUuid` when listing does not escape the scope; the
  key's own mission is always used.

So a key issued for `Field Test 2024-11-14` reads that mission's triggers and
nothing else, even when its owner can reach far more through the web app.

::: warning Webhook trigger uuids are capabilities

`POST /hooks/actions/:uuid` is unauthenticated, and `:uuid` is the trigger's
uuid. Anyone who learns it can fire the action, and the action runs as the
trigger's creator, with the creator's access checked, not the caller's. A
caller needs no rights on the mission at all, so even someone with only
<Read /> access (or none) can start that mission's webhook actions. Treat
webhook trigger uuids as secrets.

:::
