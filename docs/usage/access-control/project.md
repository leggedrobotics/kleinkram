# Project

The valid operations that can be performed on a project are:

| **Operation** | **Description**                                                     | **Access Right**                                                        |
| ------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| view          | View an existing project                                            | <Read/>                                                                 |
| create        | Create a new project                                                | <Create hint="The create rights need to be from an affiliation group"/> |
| edit Metadata | Add, change, delete or copy metadata fields, and mark them required | <Write/>                                                                |
| edit README   | Set or delete the README of the project                             | <Write/>                                                                |
| rename        | Rename the project                                                  | <Write/>                                                                |
| delete        | Delete the project                                                  | <Delete/>                                                               |

## Managing Project Access

Granting, changing and removing project access (for a user or an access group) needs <Write/> on the project, and you
can never act above your own level: you need at least the rights the entry has **before and after** the change.

- To grant <Delete/>, you need <Delete/> yourself.
- To lower or remove an entry that has <Delete/> (for example, to demote a project owner), you need <Delete/> yourself.
- With <Write/>, you can grant, change and remove entries up to <Write/>.
- Making a project public or restricted again (**General access**) needs <Delete/>, although public access itself
  is always <Read/>.

Your own level counts only memberships that have not expired. Project access cannot be set higher than <Delete/>, and
every project keeps at least one access group with <Delete/>.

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
