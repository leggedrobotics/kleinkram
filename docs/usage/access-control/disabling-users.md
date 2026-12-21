# Disabling Users

When someone leaves, an admin disables their account. A disabled user cannot sign in, and all their logins and keys stop
working. Their data stays: projects, missions and files they created keep them as creator, and their group
memberships are kept, without effect while they are disabled. Disabling can be undone at any time.

## Disable a User

Open **Access control → Users**, then the ⋯ menu of the user, and choose **Disable user**. The dialog has three steps:

1. **Review** lists what ends at once and what is kept.
2. **Transfer ownership** lists what would be left without anyone to run or manage it (see below) and lets you pick
   a new owner for each item. Every item goes to you unless you choose someone else. **Transfer all to** sets one
   owner for all items. This step only appears when the user owns such items.
3. **Confirm** asks for an optional reason, which is stored in the audit log, and for the user's email address.

Disabling takes effect at once:

- Every browser and CLI session of the user ends, and signing in again with Google, GitHub or `klein login` fails.
- Their personal [API keys](api-keys.md) and download links are revoked. Revoked keys and links stay revoked when the
  user is enabled again.
- Their queued and running actions are canceled. An action that a worker starts afterwards fails with
  `CREATOR_DISABLED`, and the key of a running action stops working.
- Their triggers stop starting actions, unless you hand them to another user.
- Their Google Drive imports that have not been processed yet are canceled. Uploads they finished before are still
  processed.
- They are left out of user search, for example when adding members to a group.

You cannot disable yourself, the last active admin, or the system user.

## Transfer Ownership

Most of what a user created only names them as its creator. A few things run as their creator or can only be managed
by them, and those are offered for transfer:

| Item                                               | What the transfer does                                                                                                                                                                                                                                                                                                            |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Triggers, including _Auto-recover MCAP_            | The new owner becomes the creator. The trigger keeps its webhook URL and runs with the new owner's access. The new owner needs the rights the action template asks for, at least <Write/>, on the trigger's mission or project, and access to the template. Projects, groups and templates handed to them in the same step count. |
| Action templates owned by the user's own group     | All versions move to the new owner's personal group.                                                                                                                                                                                                                                                                              |
| Access groups only the user can edit               | The new owner becomes an editor of the group.                                                                                                                                                                                                                                                                                     |
| Projects only the user's personal group can delete | The new owner's personal group gets <Delete/> on the project.                                                                                                                                                                                                                                                                     |

**Keep** leaves an item as it is. A kept trigger stops starting actions until the user is enabled again or an admin
gives it a new owner; a kept group or project can then only be managed by admins.

## What a Disabled User Sees

- **Web app**: the next request of an open tab leads to the login page, which says that the account is disabled.
- **CLI**: commands fail with _Account disabled_ and the message of the server.
- **Personal API keys**, for example on a robot: requests fail with HTTP 401 and `"code": "user_disabled"`. Create a
  new key as another user and replace the old one.

Download URLs that Kleinkram handed out before cannot be recalled. They stay valid until they expire: 4 hours, or 7
days for long-lived ones. Uploads that already started can finish within 4 hours.

## Enable a User Again

Open **Access control → Users**, select **Disabled** above the list, open the ⋯ menu of the user and choose **Enable
user**. The user can sign in again, and their group memberships count again. Triggers that stayed with them start
running again.

## Audit

Disabling and enabling are recorded in the system audit log (**System → Audit log**) as _User disabled_ and _User
enabled_, with the admin who did it, the reason, and what was transferred to whom. The revoked API keys appear there as
well.
