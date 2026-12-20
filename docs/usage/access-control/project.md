# Project

The valid operations that can be performed on a project are:

| **Operation**                 | **Description**                                                                                                                    | **Access Right**                                                        |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| view                          | View an existing project                                                                                                           | <Read/>                                                                 |
| create                        | Create a new project                                                                                                               | <Create hint="The create rights need to be from an affiliation group"/> |
| edit Metadata                 | Add, change, delete or copy metadata fields, and mark them required                                                                | <Write/>                                                                |
| edit README                   | Set or delete the README of the project                                                                                            | <Write/>                                                                |
| rename                        | Rename the project                                                                                                                 | <Write/>                                                                |
| use shared Lichtblick layouts | Open the [layouts shared with the project](../files/foxglove-preview.md#layouts-shared-with-the-project) in the Lichtblick preview | <Read hint="On any mission of the project"/>                            |
| share Lichtblick layouts      | Share, change, rename or delete a layout shared with the project                                                                   | <Write/>                                                                |
| delete                        | Delete the project                                                                                                                 | <Delete/>                                                               |
| audit log                     | See who changed the project and its missions                                                                                       | <Write/>                                                                |

## Your Own Access

Project and mission pages show your rights next to the title, for example `Write`. On a mission page this is the
higher of your rights on the project and on the mission itself. Click it to see where your rights come from: each
access group with its rights, `public project` for public access, and an end date where your membership or the group's
access ends.

**Show all access** lists every user and group with access to the project. Your own entry comes first, marked _(you)_,
followed by the groups you belong to, marked _including you_. With
<Delete/> the link reads **Manage access** and opens the same list as **Manage access** in the project's menu, where you
can change it; everyone else sees it read-only. The same information is available from the
API at `GET /projects/{uuid}/my-access` and `GET /missions/{uuid}/my-access`.

## Managing Project Access

Granting, changing and removing project access (for a user or an access group) needs <Write/> on the project, and you
can never act above your own level: you need at least the rights the entry has **before and after** the change.

- To grant <Delete/>, you need <Delete/> yourself.
- To lower or remove an entry that has <Delete/> (for example, to demote a project owner), you need <Delete/> yourself.
- With <Write/>, you can grant, change and remove entries up to <Write/>.
- Making a project public or restricted again (**General access**) needs <Delete/>, although public access itself
  is always <Read/>.

Your own level counts only memberships that have not expired. Project access cannot be set higher than <Delete/>, and
every project keeps at least one access group with <Delete/> that does not end. While only one entry qualifies, the
access list shows its rights with a lock and no remove button; give another user or group <Delete/> without an end date
to change or remove it.

### Finding Users and Groups

**Add user or group** searches by name among the people you already work with:

- users of your own affiliation groups (your colleagues on the same email domain);
- members of the custom groups you belong to;
- users added directly to a project you have access to.

It also finds affiliation groups, the groups you belong to, and the groups with access to projects you have <Delete/>
rights on. Anyone else is found by typing their full email address; admins find every user and group by name. A public
project, or a group's access to a project, does not connect you to anyone.

A user's email address shows in full if you typed it, share an affiliation group with them, edit a group they are a
member of, or have <Delete/> rights on a project they were added to directly. **Change Access Rights** shows these
addresses under each user's name. Otherwise you see a masked hint such as `d•••••@ethz.ch`. Lookups by full email
address are limited to 60 per user every ten minutes.

### Access Until

Under **Manage access**, and on the **Access** tab when you create a project, the rights menu of each user or group also
sets when their access to the project ends: _Never_
(the default) or a date. The menu shows it next to the rights, for example `Write · until 13.05.2027`. Setting or
changing the date counts as changing the entry, so the rules above apply.

- After the date, the user or group has no access to the project through this entry. The entry stays in the list as
  `ended`, so you can set a new date or remove it.
- The projects list of a group shows the same date next to the rights, for example `Read · until 13.05.2027` or
  `Read · ended`.
- The date has to be in the future. Public access cannot have one.
- Adding a user or group again under **Manage access** after their access ended gives them access without an end date.
- When you add a group to projects from the group's page, the rights menu of each project has the same _Access until_
  choice. Where the group already has the same or higher rights on a project, that entry and its date stay as they are;
  where its rights are raised or its access had ended, the entry takes the date you chose.

"Access until" ends one grant on one project. It is not the same as an [expiring membership](./access-group.md#membership-expiry),
which ends a user's membership in a group and with it their access to every project of that group. When both are set,
access ends at the earlier date.

### Example

**Scenario**: A research lab "Robotics Corp" wants to manage access to their "ANYmal Rough Terrain" project.

- **Admins**: The lab directors need full control. They are given `Read`, `Write`, `Delete` rights.
- **Researchers**: The researchers working on the project need to upload data and edit metadata. They are given `Read` and `Write` rights.
- **External Collaborators**: Partners from another university need to view the data but not modify it. They are given `Read` rights.

## Metadata Fields

Metadata fields (metadata types in the API) belong to a project, so the project's rights apply:

| **Operation** | **Description**                                           | **Access Right**                        |
| ------------- | --------------------------------------------------------- | --------------------------------------- |
| view          | View the fields of a project                              | <Read/>                                 |
| create        | Add a field to a project                                  | <Write/>                                |
| edit          | Rename a field, change its type or whether it is required | <Write/>                                |
| delete        | Delete a field (and, if forced, the values missions have) | <Write/>                                |
| copy          | Copy the fields of another project into this project      | <Write/> here and <Read/> on the source |
