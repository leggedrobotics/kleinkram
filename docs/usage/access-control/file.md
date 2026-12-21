# File

The valid operations that can be performed on a file are:

| **Operation** | **Description**                        | **Access Level**                                                                                        |
| ------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| view          | View an existing File                  | <Read />                                                                                                |
| download      | Download a File                        | <Read />                                                                                                |
| share         | Create a download link                 | <Read />                                                                                                |
| revoke link   | Revoke a download link                 | <Write /> <Creator hint="Whoever created the link"/>                                                    |
| create        | Create a new File                      | <Create />                                                                                              |
| new version   | Upload, restore or keep a version      | <Write /> <Creator/>                                                                                    |
| rename        | Rename a File                          | <Write /> <Creator/>                                                                                    |
| move          | Move a File                            | <Delete hint="Delete Rights are required on the Mission it is removed from, Create where it is added"/> |
| delete        | Delete a File or one of its versions   | <Delete /> <Creator/>                                                                                   |
| cancel upload | Cancel an upload that has not finished | <Delete /> <Creator hint="Whoever started the upload"/>                                                 |

The creator of a file can rename and delete it and upload new versions of it while they hold <Create/> on its mission.
Without <Create/>, for example after they were removed from the project or their access group expired, they have the
same rights on the file as anyone else.

Moving a file takes it out of its mission, so it needs <Delete/> there, also for the creator of the file, and
<Create/> on the mission it is moved to.

Files written by an action belong to the user who launched it.

A [download link](../files/files.md#download-links) lets anyone who has it download the file, without an account, until
it expires or is revoked. Whoever can read the file can create one. The user who created a link can revoke it, and so can
anyone with <Write/> on the file.

### Example

**Scenario**: A large dataset contains raw logs, processed data, and video recordings.

- **Raw Logs**: Only core engineers should be able to delete raw logs (`Delete` right).
- **Processed Data**: Researchers can generate and upload processed data (`Write` right).
- **Public Release**: A specific set of files is approved for public release. Access cannot be granted on single
  files, so copy them into a separate project and [make that project public](./base-concepts.md#public-projects).
