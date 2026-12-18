# Welcome to Kleinkram

Kleinkram is an open-source, self-hosted platform for managing and processing robotics data. It provides a structured way to store, organize, and act on your data, ensuring that your valuable field logs and datasets are never lost and always accessible.

## What can I use Kleinkram for?

- **Organize**: Keep your data structured in a strict hierarchy of Projects and Missions.
- **Store**: Securely store large robotics files like `.bag`, `.mcap`, and `.svo2`.
- **Process**: Validate, convert, and analyze your data with custom actions.
- **Collaborate**: Share data easily with your team through a centralized web interface.

![Landing Page](/assets/landingpage.png)

## Core Concepts

Kleinkram organizes data in a three-level hierarchy: **Project**, **Mission**, and **File**.

### Data Hierarchy

- **Project**: The top-level container. Projects are used to group related missions together. For example, a project could be `field-testing-2024` or `warehouse_logistics`. Access control is typically managed at the project level.
- **Mission**: A specific data collection event or experiment. A mission belongs to exactly one project. For example, `2024-05-14_calibration-run` or `obstacle-avoidance-v1.2`.
- **File**: The actual data files (e.g., `.bag`, `.mcap`, `.db3`, `.yaml`) collected during a mission. Files belong to exactly one mission.

On a mission page, the arrows at the end of the breadcrumb bar ("Mission 6 of 14") open the previous or next mission of
the project, on the same tab. The order is the one the project's mission list last had in this browser tab (its sorting,
search and filters), by name otherwise. The keys `K` and `J` do the same.

A file page has the same arrows ("File 3 of 40") for the files of its mission. They follow the mission's file list as it
was last sorted and filtered in this browser tab, by name otherwise.

### READMEs

Describe your data where others look for it. Both READMEs are written in Markdown:

- **Project**: shown on its **Project info** tab. Edit it there, or set it with `klein project readme set` (see the
  [CLI reference](./python/cli.md#project-readme)).
- **Mission**: the file called `README.md`, shown on the **Mission info** tab. Edit it there, or upload the file. Every
  change is a new [version](./files/files.md#file-versions) of the file.

A mission can show another of its Markdown files or a PDF instead, for example a report: choose **Show as README** in
the file's ⋯ menu on the **Files** tab, or pick the file from the arrow next to the README's name on **Mission info**
(`klein mission readme set` in the [CLI](./python/cli.md#mission-readme)). The Files tab marks the README with a
**README** chip. A PDF README is shown in the PDF viewer and changed by uploading a new version of it; a Markdown one is
edited on **Mission info** like `README.md`. **Stop showing as README** in the file's ⋯ menu, or deleting or moving the
file, shows `README.md` again.

A project or mission with a README opens on that tab. Editing needs <Write/> rights. If someone else saves while you
are editing, you can look at their text and decide whether to overwrite it.

A mission README shows the images stored in its mission (PNG, JPEG, WebP or SVG), referenced by file name:

```markdown
![Trajectory from the ground truth](trajectory.png)
```

Paste or drop an image into the editor to upload it to the mission; the reference is added where the cursor is. The
image is uploaded right away, also if you cancel the edit. Images from other missions or from the web are not shown;
the README shows a placeholder with the reason instead. Task lists (`- [ ]`, `- [x]`) show as checkboxes; raw HTML is
not rendered.

### Naming Rules

Names of projects, missions, files, access groups, action templates and triggers must meet the following requirements:

- Contain only ASCII letters (`a-z`, `A-Z`), digits (`0-9`), dots (`.`), underscores (`_`) and hyphens (`-`).
- Not start with a dot or a hyphen.
- Not be a UUID.

| Name of         | Length                                    | Unique within |
| --------------- | ----------------------------------------- | ------------- |
| Project         | 3 to 100 characters                       | the instance  |
| Mission         | 3 to 100 characters                       | its project   |
| File            | 3 to 50 characters, without the extension | its mission   |
| Access group    | 3 to 100 characters                       | the instance  |
| Action template | 3 to 100 characters                       | the instance  |
| Trigger         | 3 to 100 characters                       | its mission   |

The extension of a file must be one of the [supported file types](./files/files.md), in lowercase. The upload dialog of
the web interface lowercases the extension for you and offers a valid name for any other file name that breaks the rules
(**Rename to …**, or **Fix all** for several files); it uploads only the files whose names are valid.
`klein upload --fix-filenames` turns any file name into a valid one.

Valid names:

- `field-testing-2024`
- `2024-05-14_calibration-run`
- `run_01.mcap` (file)

Invalid names:

- `Field Testing 2024` (contains spaces)
- `-run-1` (starts with a hyphen)
- `a.bag` (file, shorter than 3 characters without the extension)
- `REC.MCAP` (file, uppercase extension)

These rules apply to new names. Existing projects, missions, files, action templates and triggers keep their names, and
can still be edited without renaming them: a new version of an action template keeps the name of the template. A name
that is changed must follow the rules.

### Metadata and Categories

Kleinkram allows you to organize and search your data using metadata on missions and categories on files.

| Level   | What                 | Defined     | Example                              |
| ------- | -------------------- | ----------- | ------------------------------------ |
| Mission | Metadata (key-value) | Per project | `Robot ID: anymal-d`, `Site: Zurich` |
| File    | Categories (labels)  | Per project | `Raw Data`, `Calibration`            |

#### Mission Level: Metadata

You can add key-value pairs as metadata to missions. Each key is a **metadata field** (in the API: metadata type), which defines the name and datatype (e.g. string, number, boolean, date, location, link) of a value; the value set on a mission is its **metadata**. This allows for powerful filtering and organization.

Metadata fields belong to a project. Manage them with **Metadata fields** on the project page (or the **Metadata** tab when
you create a project): add a field with a name and a type, mark it as required, delete it, or copy the fields of another
project you can read. Names are unique within a project, ignoring case (`Robot` and `robot` are the same field). Other
projects can have a field with the same name, even with another datatype. Changing the type of a field is only possible
while no mission has a value for it, and deleting a field that missions use also deletes their values (the dialog warns
you first). Editing fields needs <Write/> on the project.

The mission form shows every field of the project: required fields are marked with `*`, the others with "(optional)".
Leaving an optional field empty removes its value.

Moving a mission to another project moves its metadata to the target project's fields of the same name (ignoring case).
A field the target project doesn't have is created there as an optional field. If the target project has the name with
another datatype, the mission is not moved (`409`). The **Move mission** dialog shows this for the selected project
before you move: which values fit, which fields will be added, which required fields of the target will have no value
(the mission is still moved and shows as _Metadata missing_), and a datatype clash, which disables the button.

Values have to match their datatype. This matters most in the CLI (`--metadata` files and `--meta key=value`), since
the web UI uses a matching input for each type:

| Datatype | Accepted values                                               | Example               |
| -------- | ------------------------------------------------------------- | --------------------- |
| string   | Any text                                                      | `anymal-d`            |
| number   | A number, decimals with a dot                                 | `1.5`                 |
| boolean  | `true` or `false`, in any case (`True` from Python is fine)   | `true`                |
| date     | A date, `YYYY-MM-DD`; of a date and time only the date counts | `2024-05-13`          |
| location | Any text                                                      | `Zurich`              |
| link     | An absolute `http://` or `https://` URL                       | `https://example.com` |

A request with values that don't match is rejected as a whole with `422` and lists every invalid value, e.g.
`Metadata "recorded" must be a date like 2024-05-13`; nothing is created or changed. Besides the `message`, the
response has an `errors` list with one entry per invalid value:
`{ "field": "<metadata type uuid>", "name": "…", "error": "…" }`.

- **Enforcement**: You can mark metadata fields of a project as **required**. This ensures that all missions within a project have consistent metadata (e.g., requiring a "Robot ID" or "Location" field for every mission). The server enforces this when a mission is created: a request without a value for every required field is rejected with `409`, unless it sets `ignoreMissingMetadata` (`--ignore-missing-metadata` in the CLI). An empty or whitespace-only value counts as missing.
- **Usage**: Use this metadata to quickly find all missions performed by a specific robot or in a specific location.

##### Searching by Metadata Across Projects

A metadata filter in the search (for example `meta:robot=123`) looks for the field by name, ignoring case, in every
project you can read. Each project compares the value in its own datatype. Say project A has a `robot` field of type
string and project B one of type number:

- `meta:robot=123` matches missions of both projects whose value is `123`.
- `meta:robot=ANYmal` matches only missions of project A. `ANYmal` is not a number, so project B has no match; this is
  not an error.

The search is only rejected (`400`) if the value fits the field of no project. The suggestions show each name once,
with its datatypes, and mark names whose type differs by project. With a project selected, only the fields of that
project are suggested. In the API, pass the uuids of all fields with that name in `metadataByTypeUuid`;
`GET /metadata-types/fields` lists them per name.

::: tip Example: GrandTourDataset
The GrandTourDataset uses the metadata field `Short Name` to identify the mission in addition to the mission name `release_2024-11-04-10-57-34`. This is useful for quickly identifying the mission in the Kleinkram UI.

![Mission metadata in the UI](/assets/metadata.png)
:::

##### Filtering the Mission List

**Filters** next to the search of a project's mission list adds a filter for any column of the list and for every
metadata field of the project. A filter fits its column:

| Column                                             | Filter                                |
| -------------------------------------------------- | ------------------------------------- |
| Mission, Creator, string, link and location fields | Contains a text, ignoring case        |
| # Files, Size, number fields                       | At least and at most                  |
| Recorded, Created, date fields                     | From and to a day, both days included |
| Boolean fields                                     | True or false                         |
| Metadata verification                              | Complete or incomplete                |

**Recorded** finds the missions whose recording overlaps the days. Recorded and the metadata fields can also be filtered for missions that have a value or that are empty. A mission is
listed if it matches every filter and the search. The filters are part of the URL, so a link to the list shows the
same missions. Days of **Recorded** and **Created** are days in your browser's time zone; see
[Recording, Upload and Creation Times](./files/files.md#recording-upload-and-creation-times).

In the API, `GET /missions` takes the filters as `filters`, a JSON object keyed by column. A metadata field is keyed by
the uuid of its type, `metadata:<uuid>`, and needs `projectUuid`.

#### File Level: Categories

At the file level, you can label files with **categories**. Categories belong to a project: every mission of the
project can use them, and a file can have several.

- **Usage**: Label files as `Raw Data`, `Processed`, `Calibration`, or `Validated`. This helps in distinguishing between different types of data within the same mission.
- **Names**: Category names are unique within a project and case-sensitive. Creating a category whose name is already taken in the project is rejected (HTTP `409 Conflict`), so pick the existing category instead.
- **Description**: Each category can carry an optional description explaining which files belong into it. Descriptions are shown when selecting categories and as a tooltip on the category chips, and can be edited at any time in the _Manage categories_ tab of the category dialog.

## Next Steps: Uploading Data

The primary way to upload data to Kleinkram is using the **Kleinkram CLI**.

1.  **Install the CLI**:

    ```bash
    pip install kleinkram
    ```

2.  **Authenticate**:

    ```bash
    klein login https://datasets.example.org
    ```

    Use the address of your Kleinkram web app.

3.  **Upload Data**:
    ```bash
    klein project create my-project --description "Data of my robot"
    klein upload -p my-project -m mission-1 --create ./data/*.bag
    ```

For more details on installation and usage, see the [CLI Documentation](python/cli.md).
