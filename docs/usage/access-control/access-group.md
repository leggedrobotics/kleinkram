# Access Group

The valid operations that can be performed on an access group are:

| **Operation**  | **Description**                        | **Access Level**                                                                                                  |
| -------------- | -------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| view           | View the Access Group                  | <Any hint="Members of the group, users who share a project with it, and users with create rights" />              |
| create         | Create a new Access Group              | <Create hint="The create rights need to be from an affiliation group"/>                                           |
| add user       | Add a user to Access Group             | <CanEdit/>                                                                                                        |
| remove user    | Remove a user from the Access Group    | <CanEdit/>                                                                                                        |
| add project    | Add a project to the Access Group      | <Write hint="The user needs at least the rights they grant the access group on the project, and at least Write"/> |
| remove project | Remove a project from the Access Group | <Delete hint="From the group page. Under Manage Access on the project, Write is enough for entries up to Write"/> |
| delete         | Delete the Access Group                | <CanEdit/>                                                                                                        |

You can add several users, or add the group to several projects, in one step. Kleinkram then adds all of them or none:
if one user is already a member, or you lack the rights on one of the projects, nothing changes and the dialog shows
the reason, so you can correct the selection and try again. One step takes at most 100 users or projects; the
dialog stops at 100, so add those first and then the rest.

Every project keeps at least one access group with <Delete/> rights that do not end. Removing that group from the
project, or deleting the group, is refused until another group has <Delete/> rights without an end date.

Users with create rights can list all access groups (and all users) under **Access Control** and open each of them. A
group you are not a member of is marked _View only_: you see its members and projects, but not the members' email
addresses or the audit log. Projects of the group that you have no access to are shown with a lock and cannot be
opened. The system group behind public projects cannot be opened.

## Group Types

There are four types of access groups:

| Type            | Created by                    | Members                                                           | Can be changed by users         |
| --------------- | ----------------------------- | ----------------------------------------------------------------- | ------------------------------- |
| **Custom**      | A user, in the web interface  | Added and removed by the group's editors                          | Yes                             |
| **Primary**     | Kleinkram, one for every user | Only that user; used to give a single user access                 | No                              |
| **Affiliation** | Kleinkram, per email domain   | Every user whose email address is on that domain                  | No                              |
| **Public**      | Kleinkram, once               | Every user, implicitly; granting it access makes a project public | No; can only be granted <Read/> |

See [Base Concepts](./base-concepts.md#access-groups) for how affiliation groups, primary groups and public projects work.

When you search for users to add, members of an affiliation group find every user by name. Everyone else finds by
name only the users they already share a group or a project with, and other users by their full email address (see
[Finding Users and Groups](./project.md#finding-users-and-groups)). You see a user's full email address only if you are
both active members of the same affiliation group, or if you typed their exact address. Otherwise you see a masked hint
such as `d•••••@ethz.ch`.

## Membership Expiry

When you add a user to a custom access group, you can let the membership expire: after one week, one month, six months,
one year, or on a date you choose. The default is _Never_. The group's member list shows each membership as _Active_ or
_Expired_.

All access through the group ends when the membership expires. Kleinkram removes expired memberships from the group
every four hours.

To end one user's or group's access to a single project instead, set [Access until](./project.md#access-until) on the
project, or choose it for each project when you add the group to projects.

## Your Own Groups

Every user, including users outside an affiliation group, can list the access groups they belong to on the
**Access Groups** page with the **My Groups** filter. Only owners of a group see the email addresses of its members.
