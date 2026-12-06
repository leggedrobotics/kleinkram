# API Documentation

For each entity, the API provides a named controller, thus all requests are grouped by entity. The API follows the
RESTful API design principles.

Available Modules are:

<ApiModulesTable />

::: warning

The API is not designed to be accessed directly, but rather through the Python package, CLI or via the frontend. If you
want to access it directly, you need to pass a valid `Cookie` header and set the `kleinkram-client-version` header to the
same version as the backend is running.

The latter allows us to display depreciation warnings for outdated client packages.

Example:

```bash
curl 'http://localhost:3000/user/me' \
  -H 'Accept: application/json, text/plain, */*' \
  -H 'Kleinkram-Client-Version: 0.50.0' \
  -b 'authtoken=...; refreshtoken=...'
```

### API Key Authentication

For programmatic access, you can use an API key. Pass it in the `x-api-key` header.

```bash
curl 'http://localhost:3000/user/me' \
  -H 'x-api-key: YOUR_API_KEY' \
  -H 'Kleinkram-Client-Version: 0.50.0'
```

::: tip

**Exception:** The `/api/health` endpoint does not require a kleinkram client version header.

:::

## Deprecated Field Names

Mission metadata used to be called "tags" and metadata types "tag types". The canonical names are `metadata` (a value on
a mission) and metadata type (its definition). Until kleinkram 1.0, the API keeps accepting and returning the old names
as deprecated aliases. If a request contains both, the canonical field wins.

| Where                                       | Canonical               | Deprecated alias |
| :------------------------------------------ | :---------------------- | :--------------- |
| Mission responses                           | `metadata`              | `tags`           |
| Project responses                           | `requiredMetadataTypes` | `requiredTags`   |
| `POST /missions` (create mission)           | `metadata`              | `tags`           |
| `POST /missions` (create mission)           | `ignoreMissingMetadata` | `ignoreTags`     |
| `POST /missions/:uuid/metadata`             | `metadata`              | `tags`           |
| `POST /projects` (create project)           | `requiredMetadataTypes` | `requiredTags`   |
| `GET /files` query                          | `metadataByTypeUuid`    | `tags`           |
| `PUT /projects/:uuid/metadata-types` (body) | `metadataTypeUUIDs`     | `tagTypeUUIDs`   |

## Metadata Fields

Every metadata type (a "metadata field" in the UI) belongs to one project. Names are unique per project, ignoring case;
other projects can use the same name, even with another datatype. The fields are managed under the project:

| Endpoint                                          | Effect                                                                                                               |
| :------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------- |
| `GET /projects/:uuid/metadata-types`              | The project's fields, each with `required` and `projectUuid`.                                                        |
| `POST /projects/:uuid/metadata-types`             | Create a field: `{ name, type, description?, required? }`. `409` if the name exists in the project.                  |
| `PATCH /projects/:uuid/metadata-types/:typeUuid`  | Change `name`, `type`, `description` or `required`. Changing the type is refused (`409`) while missions have values. |
| `DELETE /projects/:uuid/metadata-types/:typeUuid` | Delete a field. `409` if missions have values, unless `?force=true`, which deletes the values too.                   |
| `POST /projects/:uuid/metadata-types/copy`        | Copy the fields of `{ sourceProjectUUID }`, a project you can read. Names that already exist are skipped.            |
| `PUT /projects/:uuid/metadata-types`              | `{ metadataTypeUUIDs }` become required, all other fields optional. Fields of other projects are rejected (`400`).   |

All but `GET` need <Write/> on the project. `POST /projects` takes `metadataTypes: [{ name, type, required?, description? }]`
to create fields with the project; `requiredMetadataTypes` there lists fields of other projects to copy into the new
project as required fields. Project responses have `metadataTypes` (all fields) and `requiredMetadataTypes` (the
required ones).

`GET /metadata-types` and `GET /metadata-types/filtered?name=&type=&projectUuid=` are read-only and list the fields of
the projects you can read. `GET /metadata-types/fields?projectUuids=a,b` returns one entry per name (ignoring case) with
its `datatypes`, `projectCount` and `metadataTypeUuids`; pass those uuids in `metadataByTypeUuid` to filter files by that
name across projects. There is no global `POST /metadata-types` any more.

Clients older than 0.67.0 are rejected with `426 Upgrade Required`, since they still resolve metadata names globally.

## Missions and Their Files

`GET /missions/:uuid` returns the mission like `GET /missions` does: with its project, creator and metadata, plus
`filesCount` and `size` (the summed size of the files' current versions). It does not list the files, since a mission can
hold thousands. List them with `GET /files?missionUUID=<uuid>`, which is paged with `take` and `skip` and can be filtered
by `fileName`. Deleted files are counted neither here nor in `GET /missions`.
