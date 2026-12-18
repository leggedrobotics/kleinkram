# Postgres

Generated from the TypeORM entities in `packages/backend-common/src/entities`. Do not edit this page by hand: after changing an entity, run `pnpm --filter kleinkram-docs run gen:entities` and commit the result.

<h2 id="accessgroupentity-access_group">AccessGroupEntity (access_group)</h2>

Defined in: `auth/access-group.entity.ts`

### Indices

| Index Definition                                                                                |
| :---------------------------------------------------------------------------------------------- |
| `@Index('unique_access_group_name', ['name'], { where: '"deletedAt" IS NULL', unique: true, })` |
| `@Index('IDX_access_group_type', ['type'])`                                                     |

### Columns

| Column             | Type                                                               | Constraints                       | Description                                                                                                                                                                         |
| :----------------- | :----------------------------------------------------------------- | :-------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`             | `varchar`                                                          | Not Null                          |                                                                                                                                                                                     |
| `memberships`      | [GroupMembershipEntity](#groupmembershipentity-group_membership)[] | OneToMany                         |                                                                                                                                                                                     |
| `project_accesses` | [ProjectAccessEntity](#projectaccessentity-project_access)[]       | OneToMany                         |                                                                                                                                                                                     |
| `mission_accesses` | [MissionAccessEntity](#missionaccessentity-mission_access)[]       | OneToMany                         |                                                                                                                                                                                     |
| `type`             | `enum`                                                             | Not Null                          |                                                                                                                                                                                     |
| `creator`          | [UserEntity](#userentity-user)                                     | FK, On Delete NO ACTION, Nullable |                                                                                                                                                                                     |
| `hidden`           | `boolean`                                                          | Not Null                          | A hidden access group is not returned in any search queries. Hidden access groups may still be accessed by referenced by UUID (e.g., when listing groups with access to a project). |

---

<h2 id="accessgroupevententity-access_group_event">AccessGroupEventEntity (access_group_event)</h2>

Defined in: `auth/access-group-event.entity.ts`

### Indices

| Index Definition                 |
| :------------------------------- |
| Column `createdAt`: `@Index()`   |
| Column `accessGroup`: `@Index()` |
| Column `apiKey`: `@Index()`      |

### Columns

| Column           | Type                                                 | Constraints                      | Description                                                                                                                                                                   |
| :--------------- | :--------------------------------------------------- | :------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uuid`           | `uuid`                                               | PK, Not Null                     |                                                                                                                                                                               |
| `createdAt`      | `timestamptz`                                        | Not Null                         |                                                                                                                                                                               |
| `type`           | `enum`                                               | Not Null                         |                                                                                                                                                                               |
| `details`        | `jsonb`                                              | Not Null                         | JSON payload for specific details. e.g. { projectUuid: "...", rights: 10 } Only store UUIDs here, names are resolved when the log is read.                                    |
| `actor`          | [UserEntity](#userentity-user)                       | FK, On Delete SET NULL, Nullable |                                                                                                                                                                               |
| `accessGroup`    | [AccessGroupEntity](#accessgroupentity-access_group) | No FK, Not Null                  | Without a foreign key, so the log outlives the group. The relation loads as `null` once the group is deleted.                                                                 |
| `groupName`      | `varchar`                                            | Nullable                         | The group's name when the event was written. Nullable so that a backend without this column can still write events while the migration that adds it runs ahead of the deploy. |
| `credentialKind` | `enum`                                               | Nullable                         | What the request that caused the event authenticated with.                                                                                                                    |
| `apiKey`         | [ApiKeyEntity](#apikeyentity-apikey) \| null         | FK, On Delete SET NULL, Nullable | The personal API key the request authenticated with.                                                                                                                          |
| `apiKeyUuid`     | `uuid`                                               | Nullable                         |                                                                                                                                                                               |
| `apiKeyName`     | `varchar(100)`                                       | Nullable                         | The name of `apiKey` when the event was written; kept when the key is deleted.                                                                                                |
| `ipAddress`      | `varchar(64)`                                        | Nullable                         | The client address of the HTTP request that caused the event, as reported by a trusted proxy. Null for events of the worker and of background jobs.                           |
| `userAgent`      | `varchar(512)`                                       | Nullable                         | The `User-Agent` of that request, cut to 512 characters.                                                                                                                      |

---

<h2 id="accountentity-account">AccountEntity (account)</h2>

Defined in: `auth/account.entity.ts`

Account entity class that represents the account of a user.
The account is used to authenticate the user.

### Columns

| Column         | Type                           | Constraints | Description                                                                                                                                                                                                                                                               |
| :------------- | :----------------------------- | :---------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `provider`     | `enum`                         | Not Null    |                                                                                                                                                                                                                                                                           |
| `user`         | [UserEntity](#userentity-user) | OneToOne    |                                                                                                                                                                                                                                                                           |
| `oauthID`      | `varchar`                      | Not Null    |                                                                                                                                                                                                                                                                           |
| `hostedDomain` | `varchar`                      | Nullable    | The `hd` claim of the last Google login: the primary domain of the Google Workspace organization that manages the account. `null` for personal Google accounts and other providers. Stored so that the sync of the affiliation groups applies the same rule as the login. |

---

<h2 id="actiondiagnosticentity-action_diagnostic">ActionDiagnosticEntity (action_diagnostic)</h2>

Defined in: `action/action-diagnostic.entity.ts`

A single message an action container reported about itself while running,
through `klein action warn` / `klein action fail`.

Diagnostics are how an action says something without having to encode it in
its exit code. They are recorded as they arrive rather than at exit, so a
container that is later OOM-killed still leaves behind everything it found
before it died.

### Indices

| Index Definition                                                                       |
| :------------------------------------------------------------------------------------- |
| `@Index('idx_action_diagnostic_dedup', [ 'actionUuid', 'severity', 'code', 'file', ])` |
| Column `action`: `@Index()`                                                            |

### Columns

| Column       | Type                                 | Constraints                     | Description                                                                                                                                                                                                                                    |
| :----------- | :----------------------------------- | :------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uuid`       | `uuid`                               | PK, Not Null                    |                                                                                                                                                                                                                                                |
| `createdAt`  | `timestamptz`                        | Not Null                        |                                                                                                                                                                                                                                                |
| `severity`   | `enum`                               | Not Null                        |                                                                                                                                                                                                                                                |
| `message`    | `varchar(500)`                       | Not Null                        |                                                                                                                                                                                                                                                |
| `code`       | `varchar(64)`                        | Nullable                        | Stable identifier the action author chooses, used to group repeated findings (`MISSING_TF`, `SHORT_RECORDING`). Optional: a one-off warning does not need one.                                                                                 |
| `file`       | `varchar(1024)`                      | Nullable                        | Free-text locator for whatever the diagnostic is about, usually a filename. Deliberately not a foreign key: actions warn about paths inside the container, topics and time ranges as often as they warn about files that exist in the mission. |
| `count`      | `integer`                            | Not Null                        | How many times this diagnostic was reported. Identical diagnostics are folded into one row with a count rather than stored repeatedly, so a loop over ten thousand files cannot flood the table.                                               |
| `details`    | `jsonb`                              | Nullable                        |                                                                                                                                                                                                                                                |
| `action`     | [ActionEntity](#actionentity-action) | FK, On Delete CASCADE, Not Null |                                                                                                                                                                                                                                                |
| `actionUuid` | `uuid`                               | Not Null                        |                                                                                                                                                                                                                                                |

---

<h2 id="actionentity-action">ActionEntity (action)</h2>

Defined in: `action/action.entity.ts`

### Indices

| Index Definition                                                                                                                        |
| :-------------------------------------------------------------------------------------------------------------------------------------- |
| Column `state`: `@Index()`                                                                                                              |
| Column `severity`: `@Index()`                                                                                                           |
| Column `failureOrigin`: `@Index()`                                                                                                      |
| Column `upstreamAction`: `@Index('IDX_action_upstream_action', ['upstreamActionUuid'], { where: '"upstreamActionUuid" IS NOT NULL', })` |

### Columns

| Column                     | Type                                                                                  | Constraints                       | Description                                                                                                                                                                                                                                                                                                                       |
| :------------------------- | :------------------------------------------------------------------------------------ | :-------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `state`                    | `enum`                                                                                | Not Null                          |                                                                                                                                                                                                                                                                                                                                   |
| `severity`                 | `enum`                                                                                | Not Null                          | The verdict of the run, orthogonal to `state`. `state` says whether the container reached the end; `severity` says what it found. It is raised by diagnostics reported during the run and by an exit code of 75, and never lowered.                                                                                               |
| `failureOrigin`            | `enum`                                                                                | Nullable                          | Who is responsible for a failure. Null unless `state` is `FAILED`, and null for actions that ran before this was recorded.                                                                                                                                                                                                        |
| `diagnostics`              | [ActionDiagnosticEntity](#actiondiagnosticentity-action_diagnostic)[]                 | OneToMany                         |                                                                                                                                                                                                                                                                                                                                   |
| `stateTransitions`         | [ActionStateTransitionEntity](#actionstatetransitionentity-action_state_transition)[] | OneToMany                         |                                                                                                                                                                                                                                                                                                                                   |
| `diagnosticCount`          | `integer`                                                                             | Not Null                          | Number of distinct diagnostics stored for this action. Denormalized so that the action list can show "3 warnings" without joining the diagnostics table for every row.                                                                                                                                                            |
| `diagnosticsTruncated`     | `boolean`                                                                             | Not Null                          | True when the action reported more distinct diagnostics than are kept and later ones were dropped.                                                                                                                                                                                                                                |
| `container`                | `json`                                                                                | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `creator`                  | [UserEntity](#userentity-user)                                                        | FK, On Delete NO ACTION, Not Null |                                                                                                                                                                                                                                                                                                                                   |
| `state_cause`              | `varchar`                                                                             | Nullable                          | The cause as text: the description at write time, or the raw message of an external error. Kept for search and for clients that predate `state_cause_code`.                                                                                                                                                                       |
| `state_cause_code`         | `varchar(64)`                                                                         | Nullable                          | Why the action is in its current state: an `ActionStateCause`, kept as text (see there). Mirrors the latest row of `stateTransitions`.                                                                                                                                                                                            |
| `state_cause_params`       | `jsonb`                                                                               | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `executionStartedAt`       | `timestamp`                                                                           | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `executionEndedAt`         | `timestamp`                                                                           | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `actionContainerStartedAt` | `timestamp`                                                                           | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `actionContainerExitedAt`  | `timestamp`                                                                           | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `mission`                  | [MissionEntity](#missionentity-mission)                                               | FK, On Delete CASCADE, Not Null   |                                                                                                                                                                                                                                                                                                                                   |
| `auditLogs`                | `json`                                                                                | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `exit_code`                | `integer`                                                                             | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `artifact_path`            | `varchar`                                                                             | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `artifacts`                | `enum`                                                                                | Not Null                          |                                                                                                                                                                                                                                                                                                                                   |
| `artifact_size`            | `integer`                                                                             | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `artifact_files`           | `json`                                                                                | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `artifactExpirationDate`   | `timestamp`                                                                           | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `key`                      | [ApiKeyEntity](#apikeyentity-apikey)                                                  | FK, On Delete NO ACTION, Nullable |                                                                                                                                                                                                                                                                                                                                   |
| `template`                 | [ActionTemplateEntity](#actiontemplateentity-action_template)                         | FK, On Delete NO ACTION, Not Null |                                                                                                                                                                                                                                                                                                                                   |
| `image`                    | `json`                                                                                | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `scriptObject`             | `varchar`                                                                             | Nullable                          | Object key of the single-file Python script this action runs, inside the scripts bucket. Null for ordinary actions, which carry their code in their image. When set, the runner hands the container a presigned URL for this object through `KLEINKRAM_SCRIPT_URL`, and the shared `script-runner` image fetches and executes it. |
| `maxRuntimeHours`          | `double precision`                                                                    | Nullable                          | Per-run runtime budget in hours, overriding the template's. Null means "use the template's `maxRuntime`". It can only lower the budget, never raise it, so a caller cannot use it to buy more runtime than the template allows.                                                                                                   |
| `worker`                   | [WorkerEntity](#workerentity-worker)                                                  | FK, On Delete NO ACTION, Nullable |                                                                                                                                                                                                                                                                                                                                   |
| `triggerSource`            | `enum`                                                                                | Not Null                          |                                                                                                                                                                                                                                                                                                                                   |
| `trigger`                  | [ActionTriggerEntity](#actiontriggerentity-action_trigger)                            | FK, On Delete SET NULL, Nullable  |                                                                                                                                                                                                                                                                                                                                   |
| `triggerUuid`              | `varchar`                                                                             | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `upstreamAction`           | [ActionEntity](#actionentity-action)                                                  | FK, On Delete SET NULL, Nullable  | The action whose completion started this one through a trigger.                                                                                                                                                                                                                                                                   |
| `upstreamActionUuid`       | `varchar`                                                                             | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `pipelineDepth`            | `integer`                                                                             | Not Null                          | How many actions completion triggers chained before this one; 0 for an action started any other way. Stored rather than walked through `upstreamAction`, which is lost when an upstream action is deleted, so a cycle of triggers stays bounded.                                                                                  |
| `file`                     | [FileEntity](#fileentity-fileentity)                                                  | FK, On Delete SET NULL, Nullable  |                                                                                                                                                                                                                                                                                                                                   |
| `fileUuid`                 | `varchar`                                                                             | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `errorHint`                | `enum`                                                                                | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `resourceUsage`            | `json`                                                                                | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `maxMemoryBytes`           | `bigint`                                                                              | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `avgCpuPercent`            | `double precision`                                                                    | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |
| `efficiencyScore`          | `double precision`                                                                    | Nullable                          |                                                                                                                                                                                                                                                                                                                                   |

---

<h2 id="actionrunnerentity-action_runner">ActionRunnerEntity (action_runner)</h2>

Defined in: `action/action-runner.entity.ts`

### Columns

| Column       | Type        | Constraints | Description |
| :----------- | :---------- | :---------- | :---------- |
| `hostname`   | `varchar`   | Not Null    |             |
| `version`    | `varchar`   | Not Null    |             |
| `gitHash`    | `varchar`   | Not Null    |             |
| `startedAt`  | `timestamp` | Not Null    |             |
| `lastSeenAt` | `timestamp` | Not Null    |             |

---

<h2 id="actionstatetransitionentity-action_state_transition">ActionStateTransitionEntity (action_state_transition)</h2>

Defined in: `action/action-state-transition.entity.ts`

One change of an action's state, and why it happened.

Rows are only ever appended, by `transitionAction`; together they are the
timeline shown on the action page. The action itself keeps a copy of the
latest state and cause so that lists can filter without a join.

### Indices

| Index Definition                                                            |
| :-------------------------------------------------------------------------- |
| `@Index('idx_action_state_transition_action', ['actionUuid', 'createdAt'])` |

### Columns

| Column        | Type                                   | Constraints                      | Description                                                                                                                     |
| :------------ | :------------------------------------- | :------------------------------- | :------------------------------------------------------------------------------------------------------------------------------ |
| `uuid`        | `uuid`                                 | PK, Not Null                     |                                                                                                                                 |
| `createdAt`   | `timestamptz`                          | Not Null                         |                                                                                                                                 |
| `state`       | `enum`                                 | Not Null                         |                                                                                                                                 |
| `causeCode`   | `varchar(64)`                          | Nullable                         | An `ActionStateCause`, kept as text: a newer service may write a code this one does not know yet.                               |
| `causeParams` | `jsonb`                                | Nullable                         |                                                                                                                                 |
| `message`     | `text`                                 | Nullable                         | The raw message if there is one, otherwise the text at write time. Shown only for codes the reader does not know; never parsed. |
| `action`      | [ActionEntity](#actionentity-action)   | FK, On Delete CASCADE, Not Null  |                                                                                                                                 |
| `actionUuid`  | `uuid`                                 | Not Null                         |                                                                                                                                 |
| `actor`       | [UserEntity](#userentity-user) \| null | FK, On Delete SET NULL, Nullable | Who caused the change, e.g. who canceled. Kept when the user is not.                                                            |
| `actorUuid`   | `uuid`                                 | Nullable                         |                                                                                                                                 |

---

<h2 id="actiontemplateentity-action_template">ActionTemplateEntity (action_template)</h2>

Defined in: `action/action-template.entity.ts`

### Indices

| Index Definition                                                                                               |
| :------------------------------------------------------------------------------------------------------------- |
| `@Index('unique_versioned_action_name', ['name', 'version'], { where: '"deletedAt" IS NULL', unique: true, })` |
| Column `ownerGroupUuid`: `@Index('IDX_action_template_owner_group')`                                           |
| Column `ownerProjectUuid`: `@Index('IDX_action_template_owner_project')`                                       |

### Check Constraints

| Check Definition                                                                                       |
| :----------------------------------------------------------------------------------------------------- |
| `@Check('CHK_action_template_single_owner', '"ownerGroupUuid" IS NULL OR "ownerProjectUuid" IS NULL')` |

### Columns

| Column             | Type                                                         | Constraints                       | Description                                                                                                                                                                                                                                                                                                                         |
| :----------------- | :----------------------------------------------------------- | :-------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `image_name`       | `varchar`                                                    | Not Null                          |                                                                                                                                                                                                                                                                                                                                     |
| `name`             | `varchar`                                                    | Not Null                          |                                                                                                                                                                                                                                                                                                                                     |
| `description`      | `varchar`                                                    | Not Null                          |                                                                                                                                                                                                                                                                                                                                     |
| `creator`          | [UserEntity](#userentity-user)                               | FK, On Delete NO ACTION, Nullable |                                                                                                                                                                                                                                                                                                                                     |
| `ownerGroup`       | [AccessGroupEntity](#accessgroupentity-access_group) \| null | FK, On Delete SET NULL, Nullable  |                                                                                                                                                                                                                                                                                                                                     |
| `ownerGroupUuid`   | `uuid`                                                       | Nullable                          |                                                                                                                                                                                                                                                                                                                                     |
| `ownerProject`     | [ProjectEntity](#projectentity-project) \| null              | FK, On Delete SET NULL, Nullable  |                                                                                                                                                                                                                                                                                                                                     |
| `ownerProjectUuid` | `uuid`                                                       | Nullable                          |                                                                                                                                                                                                                                                                                                                                     |
| `visibility`       | `enum`                                                       | Not Null                          |                                                                                                                                                                                                                                                                                                                                     |
| `command`          | `varchar`                                                    | Nullable                          |                                                                                                                                                                                                                                                                                                                                     |
| `actions`          | [ActionEntity](#actionentity-action)[]                       | OneToMany                         |                                                                                                                                                                                                                                                                                                                                     |
| `version`          | `integer`                                                    | Not Null                          |                                                                                                                                                                                                                                                                                                                                     |
| `isArchived`       | `boolean`                                                    | Not Null                          |                                                                                                                                                                                                                                                                                                                                     |
| `isSystem`         | `boolean`                                                    | Not Null                          | True for templates the platform owns rather than a user. The `script-runner` template is infrastructure: every `run-script` execution points at it, so letting one person edit or delete it would break the feature for the whole deployment. System templates are seeded by migration and rejected by the update and delete paths. |
| `cpuCores`         | `double precision`                                           | Not Null                          |                                                                                                                                                                                                                                                                                                                                     |
| `cpuMemory`        | `double precision`                                           | Not Null                          |                                                                                                                                                                                                                                                                                                                                     |
| `gpuMemory`        | `double precision`                                           | Not Null                          |                                                                                                                                                                                                                                                                                                                                     |
| `maxRuntime`       | `double precision`                                           | Not Null                          |                                                                                                                                                                                                                                                                                                                                     |
| `entrypoint`       | `varchar`                                                    | Nullable                          |                                                                                                                                                                                                                                                                                                                                     |
| `accessRights`     | `enum`                                                       | Not Null                          |                                                                                                                                                                                                                                                                                                                                     |

---

<h2 id="actiontriggerentity-action_trigger">ActionTriggerEntity (action_trigger)</h2>

Defined in: `action/action-trigger.entity.ts`

A trigger belongs either to one mission or to a whole project, never to both
or neither: dispatch and the access guards resolve its scope from that one
column.

### Check Constraints

| Check Definition                                                                           |
| :----------------------------------------------------------------------------------------- |
| `@Check('CHK_action_trigger_one_scope', 'num_nonnulls("missionUuid", "projectUuid") = 1')` |

### Columns

| Column         | Type                                                          | Constraints                       | Description |
| :------------- | :------------------------------------------------------------ | :-------------------------------- | :---------- |
| `name`         | `varchar`                                                     | Not Null                          |             |
| `description`  | `varchar`                                                     | Not Null                          |             |
| `template`     | [ActionTemplateEntity](#actiontemplateentity-action_template) | FK, On Delete NO ACTION, Not Null |             |
| `templateUuid` | `varchar`                                                     | Not Null                          |             |
| `mission`      | [MissionEntity](#missionentity-mission) \| null               | FK, On Delete CASCADE, Nullable   |             |
| `missionUuid`  | `string \| null`                                              | Nullable                          |             |
| `project`      | [ProjectEntity](#projectentity-project) \| null               | FK, On Delete CASCADE, Nullable   |             |
| `projectUuid`  | `string \| null`                                              | Nullable                          |             |
| `type`         | `enum`                                                        | Not Null                          |             |
| `config`       | `json`                                                        | Not Null                          |             |
| `creator`      | [UserEntity](#userentity-user)                                | FK, On Delete NO ACTION, Not Null |             |
| `creatorUuid`  | `varchar`                                                     | Not Null                          |             |

---

<h2 id="apikeyentity-apikey">ApiKeyEntity (apikey)</h2>

Defined in: `auth/api-key.entity.ts`

A key that authenticates requests on behalf of `user`. Only the
SHA-256 digest of the key is stored (see `api-key.helpers.ts`); the key
itself is handed out once when it is issued.

An action key reaches the one `mission` of its action with
`rights`. A personal key reaches `allProjects`, or the
`projects` and `missions` it lists, and there never more than
`rights` nor more than its owner may do at the time of the request.
Revoking a key soft-deletes it.

### Indices

| Index Definition                                                                                        |
| :------------------------------------------------------------------------------------------------------ |
| `@Index('unique_apikey_digest_active', ['keyDigest'], { where: '"deletedAt" IS NULL', unique: true, })` |

### Columns

| Column           | Type                                      | Constraints                     | Description                                                         |
| :--------------- | :---------------------------------------- | :------------------------------ | :------------------------------------------------------------------ |
| `keyDigest`      | `bytea`                                   | Not Null                        | SHA-256 of the key; the lookup key for authentication.              |
| `displayHint`    | `varchar(16)`                             | Not Null                        | Prefix and last four characters of the key, e.g. `kka_…a1b2`.       |
| `key_type`       | `enum`                                    | Not Null                        |                                                                     |
| `mission`        | [MissionEntity](#missionentity-mission)   | FK, On Delete CASCADE, Nullable | The mission of an action key; personal keys have none.              |
| `name`           | `varchar(100)`                            | Nullable                        | The name the owner gave a personal key.                             |
| `expiresAt`      | `timestamptz`                             | Nullable                        | When a personal key stops working; action keys end with their run.  |
| `allProjects`    | `boolean`                                 | Not Null                        | A personal key that reaches every project its owner can access.     |
| `projects`       | [ProjectEntity](#projectentity-project)[] | ManyToMany                      |                                                                     |
| `missions`       | [MissionEntity](#missionentity-mission)[] | ManyToMany                      |                                                                     |
| `lastUsedAt`     | `timestamptz`                             | Nullable                        | Updated at most once a minute, see `API_KEY_LAST_USED_INTERVAL_MS`. |
| `lastUsedIp`     | `varchar(64)`                             | Nullable                        |                                                                     |
| `lastUsedClient` | `varchar(32)`                             | Nullable                        | The `kleinkram-client-version` header of that request.              |
| `action`         | [ActionEntity](#actionentity-action)      | OneToOne                        |                                                                     |
| `user`           | [UserEntity](#userentity-user)            | FK, On Delete CASCADE, Nullable |                                                                     |
| `rights`         | `enum`                                    | Not Null                        |                                                                     |

---

<h2 id="apikeyrequestentity-apikey_request">ApiKeyRequestEntity (apikey_request)</h2>

Defined in: `auth/api-key-request.entity.ts`

A request made with a personal API key, shown in the key's activity.
Rows older than `API_KEY_REQUEST_RETENTION_DAYS` are deleted every night.

### Indices

| Index Definition                  |
| :-------------------------------- |
| `@Index(['apiKey', 'createdAt'])` |
| Column `createdAt`: `@Index()`    |

### Columns

| Column      | Type                                 | Constraints                     | Description                                 |
| :---------- | :----------------------------------- | :------------------------------ | :------------------------------------------ |
| `uuid`      | `uuid`                               | PK, Not Null                    |                                             |
| `createdAt` | `timestamptz`                        | Not Null                        |                                             |
| `apiKey`    | [ApiKeyEntity](#apikeyentity-apikey) | FK, On Delete CASCADE, Not Null |                                             |
| `method`    | `varchar(10)`                        | Not Null                        |                                             |
| `url`       | `text`                               | Not Null                        | Path and query, with API keys in it masked. |
| `status`    | `smallint`                           | Not Null                        |                                             |
| `ip`        | `varchar(64)`                        | Nullable                        |                                             |

---

<h2 id="authevententity-auth_event">AuthEventEntity (auth_event)</h2>

Defined in: `auth/auth-event.entity.ts`

Sign-ins, sign-outs and CLI device logins. A table of its own keeps these
frequent rows apart from the admin changes in `system_event`, so they can
be pruned on their own. The system audit log reads both.

### Indices

| Index Definition                                                     |
| :------------------------------------------------------------------- |
| `@Index('idx_auth_event_actor_created', ['actorUuid', 'createdAt'])` |
| `@Index('idx_auth_event_user_created', ['userUuid', 'createdAt'])`   |
| Column `createdAt`: `@Index()`                                       |

### Columns

| Column      | Type                                   | Constraints                      | Description                                                                                                                                                                              |
| :---------- | :------------------------------------- | :------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uuid`      | `uuid`                                 | PK, Not Null                     |                                                                                                                                                                                          |
| `createdAt` | `timestamptz`                          | Not Null                         |                                                                                                                                                                                          |
| `type`      | `enum`                                 | Not Null                         |                                                                                                                                                                                          |
| `actor`     | [UserEntity](#userentity-user) \| null | FK, On Delete SET NULL, Nullable | Who acted: the user who signed in or out, or the admin who signed a user out. Null for refused sign-ins and for Kleinkram itself.                                                        |
| `actorUuid` | `uuid`                                 | Nullable                         |                                                                                                                                                                                          |
| `user`      | [UserEntity](#userentity-user) \| null | FK, On Delete SET NULL, Nullable | The account the event is about, if Kleinkram knows it.                                                                                                                                   |
| `userUuid`  | `uuid`                                 | Nullable                         |                                                                                                                                                                                          |
| `identity`  | `varchar(320)`                         | Nullable                         | The email (or `provider:subject` without one) the sign-in was for, as it was then. Kept when the user is deleted, and the only trace of a refused sign-in of someone without an account. |
| `details`   | `jsonb`                                | Not Null                         | e.g. `{ provider: 'google', client: 'web', newAccount: false }` or `{ provider: 'github', reason: 'DOMAIN_NOT_ALLOWED' }`. Never tokens, codes or secrets.                               |

---

<h2 id="baseentity-baseentity">BaseEntity (BaseEntity)</h2>

Defined in: `base-entity.entity.ts`

Base entities class that others inherit from.
Includes unique UUID, as well as creation/modification/deletion timestamps

### Indices

| Index Definition               |
| :----------------------------- |
| Column `deletedAt`: `@Index()` |

### Columns

| Column      | Type          | Constraints  | Description                                                                           |
| :---------- | :------------ | :----------- | :------------------------------------------------------------------------------------ |
| `uuid`      | `uuid`        | PK, Not Null | Unique UUID for the entity                                                            |
| `createdAt` | `timestamptz` | Not Null     | Timestamp of when the entity was created                                              |
| `updatedAt` | `timestamptz` | Not Null     | Timestamp of when the entity was last updated                                         |
| `deletedAt` | `timestamptz` | Nullable     | Timestamp of when the entity was deleted. This field is used to soft-delete entities. |

---

<h2 id="categoryentity-category">CategoryEntity (category)</h2>

Defined in: `category/category.entity.ts`

### Indices

| Index Definition                                                                                                   |
| :----------------------------------------------------------------------------------------------------------------- |
| `@Index('unique_category_name_per_project', ['name', 'project'], { where: '"deletedAt" IS NULL', unique: true, })` |

### Columns

| Column        | Type                                    | Constraints                       | Description                                                                                                         |
| :------------ | :-------------------------------------- | :-------------------------------- | :------------------------------------------------------------------------------------------------------------------ |
| `name`        | `varchar`                               | Not Null                          |                                                                                                                     |
| `description` | `varchar`                               | Not Null                          | Optional, human readable explanation of what the category is used for. Empty string if no description was provided. |
| `project`     | [ProjectEntity](#projectentity-project) | FK, On Delete CASCADE, Nullable   |                                                                                                                     |
| `files`       | [FileEntity](#fileentity-fileentity)[]  | ManyToMany                        |                                                                                                                     |
| `creator`     | [UserEntity](#userentity-user)          | FK, On Delete NO ACTION, Nullable |                                                                                                                     |

---

<h2 id="downloadlinkentity-download_link">DownloadLinkEntity (download_link)</h2>

Defined in: `file/download-link.entity.ts`

A link that anyone who has it can download one version of a file with, until
it expires. The link points at the API rather than at the storage, so every
use passes through Kleinkram and is written to the audit log of the file.

### Indices

| Index Definition                    |
| :---------------------------------- |
| `@Index(['fileUuid', 'createdAt'])` |

### Columns

| Column          | Type                                                        | Constraints                      | Description                                                     |
| :-------------- | :---------------------------------------------------------- | :------------------------------- | :-------------------------------------------------------------- |
| `file`          | [FileEntity](#fileentity-fileentity)                        | FK, On Delete CASCADE, Nullable  |                                                                 |
| `fileUuid`      | `uuid`                                                      | Not Null                         |                                                                 |
| `version`       | [FileVersionEntity](#fileversionentity-file_version_entity) | FK, On Delete CASCADE, Nullable  | The version the link serves, whichever version is active later. |
| `versionUuid`   | `uuid`                                                      | Not Null                         |                                                                 |
| `createdBy`     | [UserEntity](#userentity-user) \| null                      | FK, On Delete SET NULL, Nullable |                                                                 |
| `createdByUuid` | `uuid`                                                      | Nullable                         |                                                                 |
| `expiresAt`     | `timestamptz`                                               | Not Null                         |                                                                 |
| `revokedAt`     | `timestamptz`                                               | Nullable                         |                                                                 |
| `revokedBy`     | [UserEntity](#userentity-user) \| null                      | FK, On Delete SET NULL, Nullable |                                                                 |
| `revokedByUuid` | `uuid`                                                      | Nullable                         |                                                                 |

---

<h2 id="fileentity-fileentity">FileEntity (FileEntity)</h2>

Defined in: `file/file.entity.ts`

### Indices

| Index Definition                                                                                                   |
| :----------------------------------------------------------------------------------------------------------------- |
| `@Index('IDX_cff24fb6f37558b50778134d28', ['mission'])`                                                            |
| `@Index('unique_file_name_per_mission', ['filename', 'mission'], { where: '"deletedAt" IS NULL', unique: true, })` |
| `@Index('IDX_file_entity_active_mission_updated', ['mission', 'updatedAt'], { where: '"deletedAt" IS NULL', })`    |
| `@Index('IDX_file_entity_active_updated', ['updatedAt', 'mission'], { where: '"deletedAt" IS NULL', })`            |

### Columns

| Column                          | Type                                                                | Constraints                       | Description                                                                                                                                                                                                                                                                          |
| :------------------------------ | :------------------------------------------------------------------ | :-------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mission`                       | [MissionEntity](#missionentity-mission)                             | FK, On Delete CASCADE, Not Null   | The mission the file belongs to.                                                                                                                                                                                                                                                     |
| `filename`                      | `varchar`                                                           | Not Null                          |                                                                                                                                                                                                                                                                                      |
| `creator`                       | [UserEntity](#userentity-user)                                      | FK, On Delete NO ACTION, Not Null | The user who created the file entry.                                                                                                                                                                                                                                                 |
| `activeVersion`                 | [FileVersionEntity](#fileversionentity-file_version_entity) \| null | FK, On Delete NO ACTION, Nullable | The version the file currently resolves to: what it is listed, previewed and downloaded as. A version that is still being uploaded is not active; it takes over once its upload is confirmed. The constraint is deferred because the two rows point at each other, see `insertFile`. |
| `activeVersionUuid`             | `uuid`                                                              | Nullable                          | Only `file-version.transitions.ts` writes it: saving a file that was loaded earlier must not undo a version that became current since.                                                                                                                                               |
| `versions`                      | [FileVersionEntity](#fileversionentity-file_version_entity)[]       | OneToMany                         | All versions belonging to this file.                                                                                                                                                                                                                                                 |
| `categories`                    | [CategoryEntity](#categoryentity-category)[]                        | ManyToMany                        |                                                                                                                                                                                                                                                                                      |
| `parent`                        | [FileEntity](#fileentity-fileentity)                                | FK, On Delete SET NULL, Nullable  | The parent file this file was derived from. e.g., If this is a .mcap converted from a .bag, the .bag is the parent.                                                                                                                                                                  |
| `derivedFiles`                  | [FileEntity](#fileentity-fileentity)[]                              | OneToMany                         | Files derived from this file.                                                                                                                                                                                                                                                        |
| `legacyDate`                    | `timestamp`                                                         | Nullable                          |                                                                                                                                                                                                                                                                                      |
| `legacyRecordingStartDate`      | `timestamp`                                                         | Nullable                          |                                                                                                                                                                                                                                                                                      |
| `legacyRecordingEndDate`        | `timestamp`                                                         | Nullable                          |                                                                                                                                                                                                                                                                                      |
| `legacyRecordingTimesCheckedAt` | `timestamp`                                                         | Nullable                          |                                                                                                                                                                                                                                                                                      |
| `legacyTopicStatsVersion`       | `integer`                                                           | Not Null                          |                                                                                                                                                                                                                                                                                      |
| `legacySize`                    | `bigint`                                                            | Nullable                          |                                                                                                                                                                                                                                                                                      |
| `legacyType`                    | `enum`                                                              | Nullable                          |                                                                                                                                                                                                                                                                                      |
| `legacyState`                   | `enum`                                                              | Not Null                          |                                                                                                                                                                                                                                                                                      |
| `legacyStateComment`            | `text`                                                              | Nullable                          |                                                                                                                                                                                                                                                                                      |
| `legacyHash`                    | `varchar`                                                           | Nullable                          |                                                                                                                                                                                                                                                                                      |
| `legacyOrigin`                  | `enum`                                                              | Nullable                          |                                                                                                                                                                                                                                                                                      |

---

<h2 id="fileevententity-file_event">FileEventEntity (file_event)</h2>

Defined in: `file/file-event.entity.ts`

### Indices

| Index Definition                |
| :------------------------------ |
| `@Index(['file', 'createdAt'])` |
| Column `createdAt`: `@Index()`  |
| Column `mission`: `@Index()`    |
| Column `apiKey`: `@Index()`     |

### Columns

| Column             | Type                                         | Constraints                      | Description                                                                                                                                         |
| :----------------- | :------------------------------------------- | :------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uuid`             | `uuid`                                       | PK, Not Null                     |                                                                                                                                                     |
| `createdAt`        | `timestamptz`                                | Not Null                         |                                                                                                                                                     |
| `type`             | `enum`                                       | Not Null                         |                                                                                                                                                     |
| `details`          | `jsonb`                                      | Not Null                         | JSON payload for specific details. e.g. { oldName: "foo.bag", newName: "bar.bag" } or { error: "Corrupted header" }                                 |
| `filenameSnapshot` | `varchar`                                    | Not Null                         | The filename when the event was written.                                                                                                            |
| `missionName`      | `varchar`                                    | Nullable                         | The name of the mission the file was in, so the event still names it after the mission is deleted.                                                  |
| `actionName`       | `varchar`                                    | Nullable                         | The template name of the action run that caused the event, so the event still names it after the run is deleted.                                    |
| `actor`            | [UserEntity](#userentity-user)               | FK, On Delete SET NULL, Nullable |                                                                                                                                                     |
| `file`             | [FileEntity](#fileentity-fileentity)         | FK, On Delete SET NULL, Nullable |                                                                                                                                                     |
| `mission`          | [MissionEntity](#missionentity-mission)      | FK, On Delete SET NULL, Nullable | The mission the event happened in; the file may have moved since.                                                                                   |
| `action`           | [ActionEntity](#actionentity-action)         | FK, On Delete SET NULL, Nullable |                                                                                                                                                     |
| `credentialKind`   | `enum`                                       | Nullable                         | What the request that caused the event authenticated with.                                                                                          |
| `apiKey`           | [ApiKeyEntity](#apikeyentity-apikey) \| null | FK, On Delete SET NULL, Nullable | The personal API key the request authenticated with.                                                                                                |
| `apiKeyUuid`       | `uuid`                                       | Nullable                         |                                                                                                                                                     |
| `apiKeyName`       | `varchar(100)`                               | Nullable                         | The name of `apiKey` when the event was written; kept when the key is deleted.                                                                      |
| `ipAddress`        | `varchar(64)`                                | Nullable                         | The client address of the HTTP request that caused the event, as reported by a trusted proxy. Null for events of the worker and of background jobs. |
| `userAgent`        | `varchar(512)`                               | Nullable                         | The `User-Agent` of that request, cut to 512 characters.                                                                                            |

---

<h2 id="fileversionentity-file_version_entity">FileVersionEntity (file_version_entity)</h2>

Defined in: `file/file-version.entity.ts`

### Indices

| Index Definition                                                                                                       |
| :--------------------------------------------------------------------------------------------------------------------- |
| `@Index('unique_file_version_number', ['fileUuid', 'versionNumber'], { where: '"deletedAt" IS NULL', unique: true, })` |
| `@Index('IDX_file_version_recording_start', ['recordingStartDate'], { where: '"deletedAt" IS NULL', })`                |
| `@Index('file_version_copy_source', ['copySourceVersionUuid'], { where: '"copySourceVersionUuid" IS NOT NULL', })`     |

### Columns

| Column                     | Type                                   | Constraints                      | Description                                                                                                                                                                                                                                                                                                                                                     |
| :------------------------- | :------------------------------------- | :------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `file`                     | [FileEntity](#fileentity-fileentity)   | FK, On Delete CASCADE, Not Null  |                                                                                                                                                                                                                                                                                                                                                                 |
| `fileUuid`                 | `uuid`                                 | Not Null                         |                                                                                                                                                                                                                                                                                                                                                                 |
| `versionNumber`            | `integer`                              | Not Null                         |                                                                                                                                                                                                                                                                                                                                                                 |
| `date`                     | `timestamptz`                          | Not Null                         | Deprecated, kept for older clients: `recordingStartDate` where it is known, the upload time otherwise. Sort and filter by `recordingStartDate` / `recordingEndDate` or `createdAt`.                                                                                                                                                                             |
| `recordingStartDate`       | `timestamptz`                          | Nullable                         | Timestamp of the first message in the recording. `null` while unknown (not yet extracted, or not a recording at all).                                                                                                                                                                                                                                           |
| `recordingEndDate`         | `timestamptz`                          | Nullable                         | Timestamp of the last message in the recording. Together with `recordingStartDate` this gives the wall-clock length of the recording.                                                                                                                                                                                                                           |
| `recordingDurationSeconds` | `double precision`                     | Nullable                         | Length of the recording in seconds, from the raw message timestamps. Also known for recordings in simulation time, whose timestamps are no dates and leave `recordingStartDate` empty.                                                                                                                                                                          |
| `recordingTimesCheckedAt`  | `timestamptz`                          | Nullable                         | When the recording window of this file was last looked for, whether or not one was found. It is what lets the backfill rotate through its backlog instead of retrying the same unreadable files forever.                                                                                                                                                        |
| `topicStatsVersion`        | `integer`                              | Not Null                         | Version of the per-topic statistics (first and last seen, chunk count, coverage, frequency) the topics of this file version were computed with. 0 means never. The topic stats backfill recomputes everything below the current version, see `TOPIC_STATS_VERSION`. A file whose index could not be read still gets the version, with the statistics left null. |
| `attachmentIndexVersion`   | `integer`                              | Not Null                         | Version of the MCAP attachment index stored for this file version, see `ATTACHMENT_INDEX_VERSION`. 0 means not indexed yet; the backfill reads every MCAP below the current version until its summary could be read.                                                                                                                                            |
| `attachmentIndexFailures`  | `smallint`                             | Not Null                         | Failed attempts of the attachment index backfill to read the summary of this file version. The backfill gives up on a file after `MAX_ATTACHMENT_INDEX_FAILURES`.                                                                                                                                                                                               |
| `unindexedAttachmentCount` | `integer`                              | Nullable                         | Attachments the file holds that are not listed: the statistics record counts more than the attachment index has, or an index entry does not lead to its record. Null when none are missing.                                                                                                                                                                     |
| `size`                     | `bigint`                               | Not Null                         |                                                                                                                                                                                                                                                                                                                                                                 |
| `type`                     | `enum`                                 | Not Null                         |                                                                                                                                                                                                                                                                                                                                                                 |
| `state`                    | `enum`                                 | Not Null                         |                                                                                                                                                                                                                                                                                                                                                                 |
| `stateComment`             | `text`                                 | Nullable                         | Diagnostic message when the state is not OK.                                                                                                                                                                                                                                                                                                                    |
| `hash`                     | `varchar`                              | Nullable                         |                                                                                                                                                                                                                                                                                                                                                                 |
| `origin`                   | `enum`                                 | Nullable                         |                                                                                                                                                                                                                                                                                                                                                                 |
| `author`                   | [UserEntity](#userentity-user) \| null | FK, On Delete SET NULL, Nullable | The user who uploaded or restored this version.                                                                                                                                                                                                                                                                                                                 |
| `uploadedByAction`         | `boolean`                              | Not Null                         | Uploaded by an action: such versions start no further actions.                                                                                                                                                                                                                                                                                                  |
| `inactiveSince`            | `timestamptz`                          | Nullable                         | Since when the version is not the current one anymore, or since when a version that never became current is known to be unusable. It is deleted `VERSION_RETENTION_DAYS` later, unless it is kept forever.                                                                                                                                                      |
| `keepForever`              | `boolean`                              | Not Null                         | Excluded from the automatic deletion of versions.                                                                                                                                                                                                                                                                                                               |
| `purgeAfter`               | `timestamptz`                          | Nullable                         | When the stored object may be removed. Set by every deletion.                                                                                                                                                                                                                                                                                                   |
| `purgedAt`                 | `timestamptz`                          | Nullable                         | When the stored object was removed.                                                                                                                                                                                                                                                                                                                             |
| `copySourceVersionUuid`    | `uuid`                                 | Nullable                         | The version a pending copy gets its data from, `null` for everything else. Set when the copy is accepted and cleared by the update that ends it. The object of the source is not removed before that.                                                                                                                                                           |
| `copyRequeues`             | `integer`                              | Not Null                         | How often the sweep queued this copy again because its job was lost.                                                                                                                                                                                                                                                                                            |
| `topics`                   | [TopicEntity](#topicentity-topic)[]    | OneToMany                        |                                                                                                                                                                                                                                                                                                                                                                 |

---

<h2 id="groupmembershipentity-group_membership">GroupMembershipEntity (group_membership)</h2>

Defined in: `auth/group-membership.entity.ts`

### Indices

| Index Definition                                                                                                         |
| :----------------------------------------------------------------------------------------------------------------------- |
| `@Index('no_duplicated_user_in_access_group', ['accessGroup', 'user'], { where: '"deletedAt" IS NULL', unique: true, })` |
| `@Index('IDX_group_membership_user', ['user'])`                                                                          |

### Columns

| Column           | Type                                                 | Constraints                     | Description                                                                                                                                                                                                                                                          |
| :--------------- | :--------------------------------------------------- | :------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accessGroup`    | [AccessGroupEntity](#accessgroupentity-access_group) | FK, On Delete CASCADE, Nullable |                                                                                                                                                                                                                                                                      |
| `user`           | [UserEntity](#userentity-user)                       | FK, On Delete CASCADE, Nullable |                                                                                                                                                                                                                                                                      |
| `expirationDate` | `timestamp`                                          | Nullable                        | The expiration date of the group membership. If the expiration data is set, the user will be treated as if they were not part of the group after the expiration date. If the expiration date is not set, the user will be treated as part of the group indefinitely. |
| `canEditGroup`   | `boolean`                                            | Not Null                        | If the user is a group admin, they can manage the group. Group admins can add and remove users from the group.                                                                                                                                                       |

---

<h2 id="ingestionjobentity-ingestion_job">IngestionJobEntity (ingestion_job)</h2>

Defined in: `file/ingestion-job.entity.ts`

### Columns

| Column               | Type                                    | Constraints                       | Description                                                                                                                                                                 |
| :------------------- | :-------------------------------------- | :-------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `identifier`         | `varchar`                               | Not Null                          | The unique identifier of the file. This is the Google Drive ID for files imported from Google Drive or the UUID for file entities created in the system for files uploaded. |
| `displayName`        | `varchar`                               | Not Null                          | The name of the file as displayed to the user in the queue list                                                                                                             |
| `state`              | `enum`                                  | Not Null                          |                                                                                                                                                                             |
| `mission`            | [MissionEntity](#missionentity-mission) | FK, On Delete CASCADE, Nullable   |                                                                                                                                                                             |
| `location`           | `enum`                                  | Not Null                          |                                                                                                                                                                             |
| `processingDuration` | `integer`                               | Nullable                          |                                                                                                                                                                             |
| `errorMessage`       | `varchar`                               | Nullable                          | Error message if the ingestion failed.                                                                                                                                      |
| `creator`            | [UserEntity](#userentity-user)          | FK, On Delete NO ACTION, Nullable |                                                                                                                                                                             |
| `file`               | [FileEntity](#fileentity-fileentity)    | FK, On Delete CASCADE, Nullable   | Link to the actual FileEntity once created. This allows us to easily join Queue -> File. CHANGED: onDelete set to CASCADE to delete this job if the file is deleted.        |

---

<h2 id="lichtblicklayoutentity-lichtblick_layout">LichtblickLayoutEntity (lichtblick_layout)</h2>

Defined in: `lichtblick/lichtblick-layout.entity.ts`

A Lichtblick layout shared with a project. Lichtblick creates and changes
these through its remote layout API ("Share with team…", "Save changes");
every user who can read a mission of the project sees them.

Deleted layouts are removed for good, so the uniqueness constraint below
only has to consider live rows.

### Indices

| Index Definition                                                                                                           |
| :------------------------------------------------------------------------------------------------------------------------- |
| `@Index('unique_lichtblick_layout_per_project', ['project', 'layoutId'], { where: '"deletedAt" IS NULL', unique: true, })` |

### Columns

| Column     | Type                                    | Constraints                      | Description                                                          |
| :--------- | :-------------------------------------- | :------------------------------- | :------------------------------------------------------------------- |
| `layoutId` | `uuid`                                  | Not Null                         | The id Lichtblick gave the layout in the browser it was shared from. |
| `name`     | `varchar(255)`                          | Not Null                         |                                                                      |
| `data`     | `jsonb`                                 | Not Null                         | Lichtblick's layout data, stored as Lichtblick sends it.             |
| `project`  | [ProjectEntity](#projectentity-project) | FK, On Delete CASCADE, Not Null  |                                                                      |
| `creator`  | [UserEntity](#userentity-user) \| null  | FK, On Delete SET NULL, Nullable |                                                                      |

---

<h2 id="lichtblicklayoutfavoriteentity-lichtblick_layout_favorite">LichtblickLayoutFavoriteEntity (lichtblick_layout_favorite)</h2>

Defined in: `lichtblick/lichtblick-layout-favorite.entity.ts`

A star a user put on a shared Lichtblick layout. Only that user sees it.
Removed for good when the user takes the star off.

### Indices

| Index Definition                                                                                                            |
| :-------------------------------------------------------------------------------------------------------------------------- |
| `@Index('unique_lichtblick_layout_favorite_per_user', ['user', 'layout'], { where: '"deletedAt" IS NULL', unique: true, })` |

### Columns

| Column   | Type                                                                | Constraints                     | Description |
| :------- | :------------------------------------------------------------------ | :------------------------------ | :---------- |
| `user`   | [UserEntity](#userentity-user)                                      | FK, On Delete CASCADE, Not Null |             |
| `layout` | [LichtblickLayoutEntity](#lichtblicklayoutentity-lichtblick_layout) | FK, On Delete CASCADE, Not Null |             |

---

<h2 id="mcapattachmententity-mcap_attachment">McapAttachmentEntity (mcap_attachment)</h2>

Defined in: `file/mcap-attachment.entity.ts`

A file embedded in an MCAP recording, as the summary section of the
recording indexes it.

Offsets point into the bytes of one stored object, so attachments hang off
`FileVersionEntity` rather than off the logical file. Neither the name
nor the times identify an attachment: MCAP allows duplicates of both, so the
position in the file does.

### Indices

| Index Definition                                           |
| :--------------------------------------------------------- |
| `@Index(['fileVersionUuid', 'ordinal'], { unique: true })` |

### Columns

| Column            | Type                                                        | Constraints                     | Description                                                                                                                |
| :---------------- | :---------------------------------------------------------- | :------------------------------ | :------------------------------------------------------------------------------------------------------------------------- |
| `fileVersion`     | [FileVersionEntity](#fileversionentity-file_version_entity) | FK, On Delete CASCADE, Nullable |                                                                                                                            |
| `fileVersionUuid` | `uuid`                                                      | Not Null                        |                                                                                                                            |
| `ordinal`         | `integer`                                                   | Not Null                        | Position among the version's attachments, in file order from 0.                                                            |
| `name`            | `text`                                                      | Not Null                        | As written, often a path such as `calibration/cam0.yaml`; may be empty.                                                    |
| `mediaType`       | `text`                                                      | Not Null                        |                                                                                                                            |
| `recordOffset`    | `bigint`                                                    | Not Null                        | Where the attachment record starts: its opcode byte.                                                                       |
| `recordLength`    | `bigint`                                                    | Not Null                        | Length of the whole record, opcode to CRC.                                                                                 |
| `dataOffset`      | `bigint`                                                    | Not Null                        | Where the attachment's own bytes start.                                                                                    |
| `dataSize`        | `bigint`                                                    | Not Null                        |                                                                                                                            |
| `logTime`         | `bigint`                                                    | Nullable                        | Nanoseconds since an epoch the recording chose, usually the Unix epoch. Null when it does not fit a signed 64-bit integer. |
| `createTime`      | `bigint`                                                    | Nullable                        | Like `logTime`; null also when the writer did not know it (0).                                                             |

---

<h2 id="metadataentity-metadata">MetadataEntity (metadata)</h2>

Defined in: `metadata/metadata.entity.ts`

### Columns

| Column           | Type                                                    | Constraints                       | Description                                                                                                             |
| :--------------- | :------------------------------------------------------ | :-------------------------------- | :---------------------------------------------------------------------------------------------------------------------- |
| `value_string`   | `varchar`                                               | Nullable                          |                                                                                                                         |
| `value_number`   | `double precision`                                      | Nullable                          |                                                                                                                         |
| `value_boolean`  | `boolean`                                               | Nullable                          |                                                                                                                         |
| `value_date`     | `date`                                                  | Nullable                          | A calendar date without time or zone, `YYYY-MM-DD` as stored and as returned (TypeORM reads `date` columns as strings). |
| `value_location` | `varchar`                                               | Nullable                          |                                                                                                                         |
| `mission`        | [MissionEntity](#missionentity-mission)                 | FK, On Delete CASCADE, Nullable   |                                                                                                                         |
| `metadataType`   | [MetadataTypeEntity](#metadatatypeentity-metadata_type) | FK, On Delete NO ACTION, Nullable |                                                                                                                         |
| `creator`        | [UserEntity](#userentity-user)                          | FK, On Delete SET NULL, Nullable  |                                                                                                                         |

---

<h2 id="metadatatypeentity-metadata_type">MetadataTypeEntity (metadata_type)</h2>

Defined in: `metadata/metadata-type.entity.ts`

A metadata field of one project (#853). Names are unique per project,
ignoring case, so the same name can have another datatype in another
project (#1395).

The unique index is on `lower(name)`, which TypeORM can't express; the
migration creates it and `synchronize: false` keeps TypeORM from dropping
it. Databases built by `synchronize` (DEV, tests) get it from
`MetadataService.onModuleInit`.

### Indices

| Index Definition                                                         |
| :----------------------------------------------------------------------- |
| `@Index('IDX_metadata_type_project_lower_name', { synchronize: false })` |

### Columns

| Column        | Type                                         | Constraints                     | Description                                       |
| :------------ | :------------------------------------------- | :------------------------------ | :------------------------------------------------ |
| `name`        | `varchar`                                    | Not Null                        |                                                   |
| `description` | `varchar`                                    | Nullable                        |                                                   |
| `datatype`    | `enum`                                       | Not Null                        |                                                   |
| `required`    | `boolean`                                    | Not Null                        | Every mission of the project must set this field. |
| `project`     | [ProjectEntity](#projectentity-project)      | FK, On Delete CASCADE, Not Null |                                                   |
| `metadata`    | [MetadataEntity](#metadataentity-metadata)[] | OneToMany                       |                                                   |

---

<h2 id="missionaccessentity-mission_access">MissionAccessEntity (mission_access)</h2>

Defined in: `auth/mission-access.entity.ts`

### Indices

| Index Definition                                                                                                                 |
| :------------------------------------------------------------------------------------------------------------------------------- |
| `@Index('no_duplicated_access_groups_per_mission', ['accessGroup', 'mission'], { where: '"deletedAt" IS NULL', unique: true, })` |

### Columns

| Column        | Type                                                 | Constraints                      | Description |
| :------------ | :--------------------------------------------------- | :------------------------------- | :---------- |
| `rights`      | `enum`                                               | Not Null                         |             |
| `accessGroup` | [AccessGroupEntity](#accessgroupentity-access_group) | FK, On Delete RESTRICT, Not Null |             |
| `mission`     | [MissionEntity](#missionentity-mission)              | FK, On Delete CASCADE, Not Null  |             |

---

<h2 id="missionentity-mission">MissionEntity (mission)</h2>

Defined in: `mission/mission.entity.ts`

### Indices

| Index Definition                                                                                                      |
| :-------------------------------------------------------------------------------------------------------------------- |
| `@Index('unique_mission_name_per_project', ['name', 'project'], { where: '"deletedAt" IS NULL', unique: true, })`     |
| `@Index('IDX_6d71c0142267fbeaba6cae0e5d', ['project'])`                                                               |
| `@Index('IDX_mission_project_recording_start', ['project', 'recordingStartDate'], { where: '"deletedAt" IS NULL', })` |
| `@Index('IDX_mission_readme_file', ['readmeFileUuid'], { where: '"readmeFileUuid" IS NOT NULL', })`                   |

### Columns

| Column               | Type                                                         | Constraints                       | Description                                                                                                                                                                                                                                                   |
| :------------------- | :----------------------------------------------------------- | :-------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`               | `varchar`                                                    | Not Null                          |                                                                                                                                                                                                                                                               |
| `project`            | [ProjectEntity](#projectentity-project)                      | FK, On Delete CASCADE, Not Null   |                                                                                                                                                                                                                                                               |
| `files`              | [FileEntity](#fileentity-fileentity)[]                       | OneToMany                         |                                                                                                                                                                                                                                                               |
| `actions`            | [ActionEntity](#actionentity-action)[]                       | OneToMany                         |                                                                                                                                                                                                                                                               |
| `ingestionJobs`      | [IngestionJobEntity](#ingestionjobentity-ingestion_job)[]    | OneToMany                         |                                                                                                                                                                                                                                                               |
| `creator`            | [UserEntity](#userentity-user)                               | FK, On Delete NO ACTION, Not Null |                                                                                                                                                                                                                                                               |
| `api_keys`           | [ApiKeyEntity](#apikeyentity-apikey)[]                       | OneToMany                         |                                                                                                                                                                                                                                                               |
| `mission_accesses`   | [MissionAccessEntity](#missionaccessentity-mission_access)[] | OneToMany                         |                                                                                                                                                                                                                                                               |
| `metadata`           | [MetadataEntity](#metadataentity-metadata)[]                 | OneToMany                         |                                                                                                                                                                                                                                                               |
| `readmeFile`         | [FileEntity](#fileentity-fileentity) \| null                 | FK, On Delete SET NULL, Nullable  | The file shown as the README of the mission, a Markdown file or a PDF of the mission. Null: the file called `README.md` is shown, if any.                                                                                                                     |
| `readmeFileUuid`     | `uuid`                                                       | Nullable                          |                                                                                                                                                                                                                                                               |
| `recordingStartDate` | `timestamptz`                                                | Nullable                          | First message timestamp over the current versions of the files of the mission, null when none of them has one. Derived data, written only by `recomputeMissionRecordingRange`, so that the mission list can sort and filter by it without reading every file. |
| `recordingEndDate`   | `timestamptz`                                                | Nullable                          | Last message timestamp, see `recordingStartDate`.                                                                                                                                                                                                             |

---

<h2 id="projectaccessentity-project_access">ProjectAccessEntity (project_access)</h2>

Defined in: `auth/project-access.entity.ts`

### Indices

| Index Definition                                                                                                                 |
| :------------------------------------------------------------------------------------------------------------------------------- |
| `@Index('no_duplicated_access_groups_per_project', ['accessGroup', 'project'], { where: '"deletedAt" IS NULL', unique: true, })` |

### Columns

| Column           | Type                                                 | Constraints                      | Description                                                                                                                                                                                                                                                                                                                  |
| :--------------- | :--------------------------------------------------- | :------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rights`         | `enum`                                               | Not Null                         |                                                                                                                                                                                                                                                                                                                              |
| `accessGroup`    | [AccessGroupEntity](#accessgroupentity-access_group) | FK, On Delete RESTRICT, Not Null |                                                                                                                                                                                                                                                                                                                              |
| `project`        | [ProjectEntity](#projectentity-project)              | FK, On Delete CASCADE, Not Null  |                                                                                                                                                                                                                                                                                                                              |
| `expirationDate` | `timestamp`                                          | Nullable                         | When the access group's access to this project ends. `null` keeps it until it is removed. This is the end of the grant, separate from the end of a membership (`GroupMembershipEntity.expirationDate`): a member loses access at the earlier of the two. Expired grants stay in the table, the permission view ignores them. |

---

<h2 id="projectentity-project">ProjectEntity (project)</h2>

Defined in: `project/project.entity.ts`

### Indices

| Index Definition                                                                                  |
| :------------------------------------------------------------------------------------------------ |
| `@Index('unique_project_name_active', ['name'], { where: '"deletedAt" IS NULL', unique: true, })` |

### Columns

| Column                   | Type                                                         | Constraints                       | Description                                                                                                                               |
| :----------------------- | :----------------------------------------------------------- | :-------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------- |
| `name`                   | `varchar`                                                    | Not Null                          | The name of the project. This is the name that will be displayed in the UI. The name must be unique among active (non-deleted) projects.  |
| `missions`               | [MissionEntity](#missionentity-mission)[]                    | OneToMany                         |                                                                                                                                           |
| `project_accesses`       | [ProjectAccessEntity](#projectaccessentity-project_access)[] | OneToMany                         |                                                                                                                                           |
| `description`            | `varchar`                                                    | Not Null                          |                                                                                                                                           |
| `creator`                | [UserEntity](#userentity-user)                               | FK, On Delete NO ACTION, Not Null |                                                                                                                                           |
| `metadataTypes`          | [MetadataTypeEntity](#metadatatypeentity-metadata_type)[]    | OneToMany                         | The metadata fields of this project. Every field belongs to exactly one project; `required` marks the ones every mission must set.        |
| `categories`             | [CategoryEntity](#categoryentity-category)[]                 | OneToMany                         |                                                                                                                                           |
| `autoConvert`            | `boolean`                                                    | Not Null                          |                                                                                                                                           |
| `foxglovePreviewEnabled` | `boolean`                                                    | Not Null                          | Whether the Preview tab of the project's missions shows its files in an embedded Foxglove viewer. Signed Foxglove links are not affected. |
| `autoRecoverMcap`        | `boolean`                                                    | Not Null                          | Whether files that ingestion finds corrupted get the MCAP recovery action. Kept in sync with the project's `CORRUPTED_FILE` trigger.      |
| `triggers`               | [ActionTriggerEntity](#actiontriggerentity-action_trigger)[] | OneToMany                         |                                                                                                                                           |
| `stars`                  | [ProjectStarEntity](#projectstarentity-project_star)[]       | OneToMany                         |                                                                                                                                           |

---

<h2 id="projectevententity-project_event">ProjectEventEntity (project_event)</h2>

Defined in: `project/project-event.entity.ts`

A change to a project, one of its missions or their metadata. Every
reference is `SET NULL` and comes with a name snapshot, so the history
stays readable after the project or mission is gone.

### Indices

| Index Definition                     |
| :----------------------------------- |
| `@Index(['project', 'createdAt'])`   |
| `@Index(['mission', 'createdAt'])`   |
| Column `createdAt`: `@Index()`       |
| Column `actor`: `@Index()`           |
| Column `apiKey`: `@Index()`          |
| Column `previousProject`: `@Index()` |

### Columns

| Column            | Type                                            | Constraints                      | Description                                                                                                                                                                   |
| :---------------- | :---------------------------------------------- | :------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uuid`            | `uuid`                                          | PK, Not Null                     |                                                                                                                                                                               |
| `createdAt`       | `timestamptz`                                   | Not Null                         |                                                                                                                                                                               |
| `type`            | `enum`                                          | Not Null                         |                                                                                                                                                                               |
| `details`         | `jsonb`                                         | Not Null                         | What changed, e.g. `{ name: { before: 'run 1', after: 'run 2' } }`; only the fields that changed. Long text such as a README is recorded by its length and hash, not as text. |
| `ipAddress`       | `varchar(64)`                                   | Nullable                         | The client address of the HTTP request that caused the event, as reported by a trusted proxy. Null for events of the worker and of background jobs.                           |
| `userAgent`       | `varchar(512)`                                  | Nullable                         | The `User-Agent` of that request, cut to 512 characters.                                                                                                                      |
| `actor`           | [UserEntity](#userentity-user) \| null          | FK, On Delete SET NULL, Nullable |                                                                                                                                                                               |
| `credentialKind`  | `enum`                                          | Nullable                         | What the request that caused the event authenticated with.                                                                                                                    |
| `apiKey`          | [ApiKeyEntity](#apikeyentity-apikey) \| null    | FK, On Delete SET NULL, Nullable | The personal API key the request authenticated with.                                                                                                                          |
| `apiKeyUuid`      | `uuid`                                          | Nullable                         |                                                                                                                                                                               |
| `apiKeyName`      | `varchar(100)`                                  | Nullable                         | The name of `apiKey` when the event was written; kept when the key is deleted.                                                                                                |
| `project`         | [ProjectEntity](#projectentity-project) \| null | FK, On Delete SET NULL, Nullable | For a moved mission, the project it was moved to.                                                                                                                             |
| `projectName`     | `varchar`                                       | Not Null                         |                                                                                                                                                                               |
| `mission`         | [MissionEntity](#missionentity-mission) \| null | FK, On Delete SET NULL, Nullable | Null for events about the project itself.                                                                                                                                     |
| `missionName`     | `varchar`                                       | Nullable                         |                                                                                                                                                                               |
| `previousProject` | [ProjectEntity](#projectentity-project) \| null | FK, On Delete SET NULL, Nullable | For a moved mission, the project it was moved from.                                                                                                                           |

---

<h2 id="projectreadmeentity-project_readme">ProjectReadmeEntity (project_readme)</h2>

Defined in: `project/project-readme.entity.ts`

One version of the README of a project, in Markdown. The README of a
project is its newest version; a project without one has no rows.

Saving always adds a row. The unique index decides between two people who
edit at the same time: both try to add the same version and one fails.

The text lives here rather than on the project so that listing projects
never loads it.

### Indices

| Index Definition                                                                     |
| :----------------------------------------------------------------------------------- |
| `@Index('unique_project_readme_version', ['project', 'version'], { unique: true, })` |

### Columns

| Column    | Type                                    | Constraints                       | Description                                                                                                                |
| :-------- | :-------------------------------------- | :-------------------------------- | :------------------------------------------------------------------------------------------------------------------------- |
| `project` | [ProjectEntity](#projectentity-project) | FK, On Delete CASCADE, Not Null   |                                                                                                                            |
| `version` | `integer`                               | Not Null                          | Starts at 1 and goes up with every save, also after the README was deleted: a number never stands for two different texts. |
| `content` | `text`                                  | Not Null                          |                                                                                                                            |
| `author`  | [UserEntity](#userentity-user)          | FK, On Delete NO ACTION, Not Null | The user who saved this version.                                                                                           |

---

<h2 id="projectstarentity-project_star">ProjectStarEntity (project_star)</h2>

Defined in: `project/project-star.entity.ts`

A star marks a project as a favorite of a single user.

Stars are a per-user preference, not an access right: starring a project
neither grants nor requires more than READ access, and the star is only ever
visible to the user who created it.

Stars are removed for good when a user un-stars a project (there is nothing
worth restoring), so the uniqueness constraint below only has to consider
live rows.

### Indices

| Index Definition                                                                                               |
| :------------------------------------------------------------------------------------------------------------- |
| `@Index('unique_project_star_per_user', ['user', 'project'], { where: '"deletedAt" IS NULL', unique: true, })` |

### Columns

| Column    | Type                                    | Constraints                     | Description |
| :-------- | :-------------------------------------- | :------------------------------ | :---------- |
| `user`    | [UserEntity](#userentity-user)          | FK, On Delete CASCADE, Not Null |             |
| `project` | [ProjectEntity](#projectentity-project) | FK, On Delete CASCADE, Not Null |             |

---

<h2 id="sessionentity-user_session">SessionEntity (user_session)</h2>

Defined in: `auth/session.entity.ts`

One login of a user, in the web app or the CLI.

The refresh token of a session is never stored: it is derived from the
session, its `generation` and `secret` with an HMAC keyed by the server's
JWT secret, see `SessionService`. Every refresh increases the generation,
so a copied old refresh token is detected and ends the session.

Access tokens name their session (`sid`), so revoking a session takes
effect on the next request.

### Indices

| Index Definition                                             |
| :----------------------------------------------------------- |
| `@Index('idx_user_session_user', ['userUuid', 'revokedAt'])` |

### Columns

| Column          | Type                           | Constraints                     | Description                                                                                                                                                                                                                                               |
| :-------------- | :----------------------------- | :------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uuid`          | `uuid`                         | PK, Not Null                    |                                                                                                                                                                                                                                                           |
| `user`          | [UserEntity](#userentity-user) | FK, On Delete CASCADE, Not Null |                                                                                                                                                                                                                                                           |
| `userUuid`      | `uuid`                         | Not Null                        |                                                                                                                                                                                                                                                           |
| `kind`          | `enum`                         | Not Null                        |                                                                                                                                                                                                                                                           |
| `name`          | `varchar(255)`                 | Nullable                        | Browser or host name, shown in the list of sessions.                                                                                                                                                                                                      |
| `platform`      | `varchar(255)`                 | Nullable                        | Operating system, shown in the list of sessions.                                                                                                                                                                                                          |
| `clientVersion` | `varchar(64)`                  | Nullable                        | CLI or web app version that started the session.                                                                                                                                                                                                          |
| `createdAt`     | `timestamptz`                  | Not Null                        |                                                                                                                                                                                                                                                           |
| `lastUsedAt`    | `timestamptz`                  | Not Null                        | Last refresh; the idle limit counts from here.                                                                                                                                                                                                            |
| `lastUsedIp`    | `varchar(64)`                  | Nullable                        | Client address of the sign-in or the last refresh.                                                                                                                                                                                                        |
| `expiresAt`     | `timestamptz`                  | Not Null                        | Absolute end of the session, no matter how actively it is used.                                                                                                                                                                                           |
| `revokedAt`     | `timestamptz`                  | Nullable                        |                                                                                                                                                                                                                                                           |
| `revokedReason` | `varchar(32)`                  | Nullable                        | Why the session ended early, e.g. `logout`, `user`, `reuse`.                                                                                                                                                                                              |
| `rotating`      | `boolean`                      | Not Null                        | Whether refresh tokens of this session rotate. Set once the client is known to store rotated tokens (web app, CLI 0.67+) and never switched off again, so a caller cannot opt out of rotation (and its reuse detection) by sending an old client version. |
| `generation`    | `integer`                      | Not Null                        | Number of the current refresh token, increased on every rotation.                                                                                                                                                                                         |
| `rotatedAt`     | `timestamptz`                  | Nullable                        | When the current refresh token replaced the previous one.                                                                                                                                                                                                 |
| `secret`        | `varchar(64)`                  | Not Null                        | Per-session input to the refresh token HMAC.                                                                                                                                                                                                              |

---

<h2 id="systemevententity-system_event">SystemEventEntity (system_event)</h2>

Defined in: `system/system-event.entity.ts`

Instance-wide changes by admins: settings, maintenance jobs and user email changes.

### Indices

| Index Definition               |
| :----------------------------- |
| Column `createdAt`: `@Index()` |
| Column `apiKey`: `@Index()`    |

### Columns

| Column           | Type                                         | Constraints                      | Description                                                                                                                                         |
| :--------------- | :------------------------------------------- | :------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| `uuid`           | `uuid`                                       | PK, Not Null                     |                                                                                                                                                     |
| `createdAt`      | `timestamptz`                                | Not Null                         |                                                                                                                                                     |
| `type`           | `enum`                                       | Not Null                         |                                                                                                                                                     |
| `details`        | `jsonb`                                      | Not Null                         | e.g. `{ key: 'foxglovePreviewEnabled', from: true, to: false }`, `{ job: 'RECALCULATE_HASHES' }` or `{ userUuid, userName, from, to }`              |
| `actor`          | [UserEntity](#userentity-user) \| null       | FK, On Delete SET NULL, Nullable |                                                                                                                                                     |
| `credentialKind` | `enum`                                       | Nullable                         | What the request that caused the event authenticated with.                                                                                          |
| `apiKey`         | [ApiKeyEntity](#apikeyentity-apikey) \| null | FK, On Delete SET NULL, Nullable | The personal API key the request authenticated with.                                                                                                |
| `apiKeyUuid`     | `uuid`                                       | Nullable                         |                                                                                                                                                     |
| `apiKeyName`     | `varchar(100)`                               | Nullable                         | The name of `apiKey` when the event was written; kept when the key is deleted.                                                                      |
| `ipAddress`      | `varchar(64)`                                | Nullable                         | The client address of the HTTP request that caused the event, as reported by a trusted proxy. Null for events of the worker and of background jobs. |
| `userAgent`      | `varchar(512)`                               | Nullable                         | The `User-Agent` of that request, cut to 512 characters.                                                                                            |

---

<h2 id="systemsettingentity-system_setting">SystemSettingEntity (system_setting)</h2>

Defined in: `system/system-setting.entity.ts`

Instance-wide settings that admins change at runtime, one row per key.
A missing row means the setting has its default value.

### Columns

| Column      | Type          | Constraints  | Description |
| :---------- | :------------ | :----------- | :---------- |
| `key`       | `varchar(64)` | PK, Not Null |             |
| `value`     | `jsonb`       | Not Null     |             |
| `updatedAt` | `timestamptz` | Not Null     |             |

---

<h2 id="topicentity-topic">TopicEntity (topic)</h2>

Defined in: `topic/topic.entity.ts`

### Indices

| Index Definition                 |
| :------------------------------- |
| Column `fileVersion`: `@Index()` |

### Columns

| Column            | Type                                                        | Constraints                     | Description                                                                                                                                                                                                                                                                                                                                                                                                   |
| :---------------- | :---------------------------------------------------------- | :------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `name`            | `varchar`                                                   | Not Null                        |                                                                                                                                                                                                                                                                                                                                                                                                               |
| `type`            | `varchar`                                                   | Not Null                        |                                                                                                                                                                                                                                                                                                                                                                                                               |
| `nrMessages`      | `bigint`                                                    | Not Null                        |                                                                                                                                                                                                                                                                                                                                                                                                               |
| `messageEncoding` | `varchar`                                                   | Not Null                        |                                                                                                                                                                                                                                                                                                                                                                                                               |
| `frequency`       | `double precision`                                          | Nullable                        | Messages per second between `firstSeen` and `lastSeen`, not over the whole recording. Null when the topic has no rate: a single message, a zero span, no message counts, or a one-shot topic (fewer than five chunks, in a file of at least five). Where the per-topic span is unknown (db3, MCAPs without message indexes, files not yet backfilled) it is still the message count over the whole recording. |
| `firstSeen`       | `timestamptz`                                               | Nullable                        | Start of the first chunk that holds the topic. Accurate to one chunk; null while unknown (see `FileVersionEntity.topicStatsVersion`).                                                                                                                                                                                                                                                                         |
| `lastSeen`        | `timestamptz`                                               | Nullable                        | End of the last chunk that holds the topic, null while unknown.                                                                                                                                                                                                                                                                                                                                               |
| `chunkCount`      | `integer`                                                   | Nullable                        | Chunks with at least one message of the topic, null while unknown.                                                                                                                                                                                                                                                                                                                                            |
| `coverage`        | `jsonb`                                                     | Nullable                        | Where the topic has data, as `[startMs, endMs]` spans in milliseconds since the file's recording start. Null while unknown.                                                                                                                                                                                                                                                                                   |
| `fileVersion`     | [FileVersionEntity](#fileversionentity-file_version_entity) | FK, On Delete CASCADE, Nullable | Topics are extracted from the bytes of one concrete file version, so they hang off `FileVersionEntity` rather than off the logical file. Set `fileVersionUuid` explicitly when creating a topic.                                                                                                                                                                                                              |
| `fileVersionUuid` | `uuid`                                                      | Nullable                        |                                                                                                                                                                                                                                                                                                                                                                                                               |
| `legacyFileUuid`  | `uuid`                                                      | Nullable                        | From before versions existed, see the legacy columns of the file.                                                                                                                                                                                                                                                                                                                                             |

---

<h2 id="uploadentity-upload">UploadEntity (upload)</h2>

Defined in: `file/upload.entity.ts`

One attempt to upload the content of a file.

The uuid is the only storage key the uploader gets credentials for, and it
is not the key the file is served from: confirming the upload moves the
object there. Storage credentials cannot be revoked, so this is what keeps
them from changing the content later. A retry is a new attempt with a new
key, out of reach of the credentials of the one before.

### Indices

| Index Definition                   |
| :--------------------------------- |
| `@Index(['file', 'createdAt'])`    |
| `@Index(['version', 'createdAt'])` |

### Columns

| Column          | Type                                                                | Constraints                      | Description                                                                                                                                                                      |
| :-------------- | :------------------------------------------------------------------ | :------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `file`          | [FileEntity](#fileentity-fileentity) \| null                        | FK, On Delete SET NULL, Nullable | Null once the file row is gone; the object may still be there.                                                                                                                   |
| `version`       | [FileVersionEntity](#fileversionentity-file_version_entity) \| null | FK, On Delete SET NULL, Nullable | The version the attempt uploads the content of.                                                                                                                                  |
| `sealStartedAt` | `timestamp`                                                         | Nullable                         | When the object was found under the key of this attempt, just before it was moved. Only with this set can an object that is already at the final key be the one of this attempt. |
| `sealedAt`      | `timestamp`                                                         | Nullable                         | When the object was moved to the key the file is served from.                                                                                                                    |

---

<h2 id="userentity-user">UserEntity (user)</h2>

Defined in: `user/user.entity.ts`

### Columns

| Column              | Type                                                               | Constraints                       | Description                                                                                                                                                                                                           |
| :------------------ | :----------------------------------------------------------------- | :-------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`              | `varchar`                                                          | Not Null                          | The name of the user. This is the name that will be displayed in the UI. The name gets automatically extracted from the oauth provider. @example 'John Doe'                                                           |
| `email`             | `varchar`                                                          | Unique, Not Null                  | The email of the user. This is the email that will be displayed in the UI. The email gets automatically extracted from the oauth provider. @example 'john.doe@example.com' The email is unique and cannot be changed. |
| `role`              | `enum`                                                             | Not Null                          | The role of the user. The role determines what the user can do in the application. @example 'USER' @see UserRole                                                                                                      |
| `hidden`            | `boolean`                                                          | Not Null                          | A hidden user is not returned in any search queries. Hidden users may still be accessed by their UUID (e.g., when listing group memberships).                                                                         |
| `avatarUrl`         | `varchar`                                                          | Nullable                          | The avatar url of the user. This is the url of the avatar that will be displayed in the UI. The avatar url gets automatically extracted from the oauth provider. @example 'https://example.com/avatar.jpg'            |
| `sessionsRevokedAt` | `timestamptz`                                                      | Nullable                          | When an admin last signed the user out everywhere (or changed the email). CLI logins approved at or before this time get no session.                                                                                  |
| `account`           | [AccountEntity](#accountentity-account)                            | FK, On Delete NO ACTION, Nullable |                                                                                                                                                                                                                       |
| `memberships`       | [GroupMembershipEntity](#groupmembershipentity-group_membership)[] | OneToMany                         |                                                                                                                                                                                                                       |
| `projects`          | [ProjectEntity](#projectentity-project)[]                          | OneToMany                         |                                                                                                                                                                                                                       |
| `starredProjects`   | [ProjectStarEntity](#projectstarentity-project_star)[]             | OneToMany                         |                                                                                                                                                                                                                       |
| `missions`          | [MissionEntity](#missionentity-mission)[]                          | OneToMany                         |                                                                                                                                                                                                                       |
| `files`             | [FileEntity](#fileentity-fileentity)[]                             | OneToMany                         |                                                                                                                                                                                                                       |
| `queues`            | [IngestionJobEntity](#ingestionjobentity-ingestion_job)[]          | OneToMany                         |                                                                                                                                                                                                                       |
| `submittedActions`  | [ActionEntity](#actionentity-action)[]                             | OneToMany                         |                                                                                                                                                                                                                       |
| `templates`         | [ActionTemplateEntity](#actiontemplateentity-action_template)[]    | OneToMany                         |                                                                                                                                                                                                                       |
| `metadata`          | [MetadataEntity](#metadataentity-metadata)[]                       | OneToMany                         |                                                                                                                                                                                                                       |
| `api_keys`          | [ApiKeyEntity](#apikeyentity-apikey)[]                             | OneToMany                         |                                                                                                                                                                                                                       |
| `categories`        | [CategoryEntity](#categoryentity-category)[]                       | OneToMany                         |                                                                                                                                                                                                                       |
| `triggers`          | [ActionTriggerEntity](#actiontriggerentity-action_trigger)[]       | OneToMany                         |                                                                                                                                                                                                                       |

---

<h2 id="workerentity-worker">WorkerEntity (worker)</h2>

Defined in: `worker/worker.entity.ts`

### Indices

| Index Definition                                                                                             |
| :----------------------------------------------------------------------------------------------------------- |
| `@Index('unique_worker_identifier_active', ['identifier'], { where: '"deletedAt" IS NULL', unique: true, })` |

### Columns

| Column       | Type                                   | Constraints | Description |
| :----------- | :------------------------------------- | :---------- | :---------- |
| `identifier` | `varchar`                              | Not Null    |             |
| `hostname`   | `varchar`                              | Not Null    |             |
| `cpuMemory`  | `double precision`                     | Not Null    |             |
| `gpuModel`   | `varchar`                              | Nullable    |             |
| `gpuMemory`  | `double precision`                     | Not Null    |             |
| `cpuCores`   | `integer`                              | Not Null    |             |
| `cpuModel`   | `varchar`                              | Not Null    |             |
| `storage`    | `integer`                              | Not Null    |             |
| `lastSeen`   | `timestamp`                            | Not Null    |             |
| `reachable`  | `boolean`                              | Not Null    |             |
| `actions`    | [ActionEntity](#actionentity-action)[] | OneToMany   |             |

---
