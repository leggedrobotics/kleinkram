# Preview in Foxglove or Lichtblick

The **Preview** tab of a mission opens its `.mcap` and `.bag` files in an embedded viewer:

- [Foxglove](https://foxglove.dev) needs a Foxglove account; the viewer asks you to sign in the first time.
- [Lichtblick](https://github.com/lichtblick-suite/lichtblick), an open-source viewer, needs no account. It is
  available when the operator runs it (see [Notes for operators](#notes-for-operators)), and it stores shared layouts
  in Kleinkram.

If both are available, switch between them at the top of the file list. Kleinkram remembers your choice in this
browser.

## Open the preview

- Open a mission and select the **Preview** tab. All files of the most common format are selected and loaded.
- Or select files on the **Files** tab and click **Preview** in the selection bar. Only those files are loaded. If they
  mix formats, only the files of the first format are loaded, and a message says how many were skipped.

Both viewers merge files of one format only. If a mission has both `.mcap` and `.bag` files, switch between them with
the format toggle above the file list. Only files in state `OK` or `FOUND` are listed.

## Foxglove settings

| Setting                  | What it does                                                                                                                                                                        |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Foxglove organization    | Slug of the Foxglove organization you sign in to inside the viewer. Remembered in this browser.                                                                                     |
| Stream                   | Foxglove fetches signed download links and reads only the parts of each file it needs. Best for large files.                                                                        |
| Download first           | Kleinkram downloads the selected files completely in the browser and hands them to Foxglove. Foxglove needs no access to the storage. Used by default on a local `localhost` setup. |
| Compare instead of merge | Only with _Download first_: shows the files side by side instead of as one merged timeline.                                                                                         |
| Project / Mission layout | Foxglove keeps the panel layout in this browser, either one per project or one per mission.                                                                                         |

The toolbar also exports the current layout as JSON and switches the preview to fullscreen.

## Lichtblick

Lichtblick streams the files through signed download links and reads only the parts it needs. It merges at most 25
`.mcap` files; with more selected, it opens the first 25 by name. It opens one `.bag` file at a time, the first selected
by name.

### Layouts shared with the project

In Lichtblick's **Layouts** sidebar, the **Organization** section holds the layouts shared with the mission's project.
Everyone who can read a mission of the project sees them; changing them needs `Write` rights on the project.

- **Share a layout:** right-click a layout under **Personal** and choose **Share with team…**. Lichtblick stores a copy
  in Kleinkram under the name you enter.
- **Change a shared layout:** select it, rearrange the panels, then choose **Save changes** on the layout. Lichtblick
  asks for confirmation, because the change applies to everyone in the project.
- **Rename** and **Delete** on a shared layout change it for everyone as well.
- **Star** a shared layout to mark it as a favorite. Stars are personal.

Layouts under **Personal** stay in your browser. Kleinkram does not see them until you share them.

To import a layout file, drag the `.json` file onto Lichtblick and choose **Local** (your browser) or **Organization**
(the project). The **Import from file…** entry of the sidebar does not work in the preview: browsers refuse its file
picker in an embedded page.

## Choose the viewers and turn the preview off

The Preview tab is on by default. Two switches hide it, and the tab is shown only when both are on:

- **Per project:** a user with `Write` rights on the project turns off **Show the Preview tab in missions** on the
  **Settings** tab of the project's edit dialog. The same switch is on the **Settings** tab when creating a project.
- **For the whole instance:** an admin turns off **Foxglove preview** under **Settings** on the System page. The API
  equivalent is `PUT /system/settings` with `{ "foxglovePreviewEnabled": false }`; only admins may call it.

When Lichtblick is available, an admin chooses under **Preview viewers** on the same page whether the Preview tab
offers Foxglove, Lichtblick or both (`PUT /system/settings` with `{ "previewViewers": "LICHTBLICK" }`, `"FOXGLOVE"` or
`"BOTH"`). Both is the default.

Turning the preview off hides the Preview tab and the **Preview** button on the Files tab. A link to a mission's preview
then opens its file list. The signed Foxglove links of single files keep working.

## Notes for operators

- The signed file links under `/integrations/foxglove/` answer CORS requests from `https://app.foxglove.dev`,
  `https://embed.foxglove.dev` and the Lichtblick origin (`GET` and `HEAD`, without credentials). All other API routes
  accept only `FRONTEND_URL` and `DOCS_URL`, apart from the layout API below.
- **Running Lichtblick:** Kleinkram ships a Lichtblick image (`kleinkram:lichtblick-<version>`), built from a pinned
  Lichtblick release with one patch, `docker/lichtblick/post-message-auth-provider.patch`. With it, the embedded
  Lichtblick receives a short-lived token from the Kleinkram page and sends it to Kleinkram's layout API. Start it with
  `docker compose --profile lichtblick up -d` in `self-hosting/` and set `LICHTBLICK_URL` to its public address (see
  [Self-hosting](../../development/self-hosting.md)). Without `LICHTBLICK_URL`, the Preview tab offers Foxglove only.
- **Serve Lichtblick on an origin of its own,** such as `https://lichtblick.kleinkram.example.org`, not under the
  frontend's origin. Lichtblick runs extensions that users install, and those must not run with the user's Kleinkram
  session.
- **Layout API:** Lichtblick calls `/integrations/lichtblick/` with `Authorization: Bearer <token>`. These routes answer
  CORS requests from the Lichtblick origin only. A token is valid for 15 minutes and for the layouts of one project;
  rights are checked on every request, and the token stops working when its mission moves to another project. Only a
  signed-in user gets a token, not an API key.
- **Signed links in Lichtblick:** Lichtblick shows the signed file links as the name of the data source and lists them
  under **Recent data sources** in the user's browser. They expire after 4 hours. Reloading the Lichtblick frame on its
  own fails to reopen them; reloading the Kleinkram page works.
