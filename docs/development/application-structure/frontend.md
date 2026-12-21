# Frontend

The Frontend is a Vue3 application with the Quasar Framework & Component Library. It is responsible for the user
interface. The Frontend is statically served by the Nginx in the Frontend container.

::: tip External Resources
Check out the [Vue documentation](https://v3.vuejs.org/guide/introduction.html) and the [Quasar
documentation](https://quasar.dev/).
:::

## Structure

Within the `frontend` directory, at the root level are the key configuration files for the frontend application.
The `src` directory contains the source code for the application. The `public` directory contains the static files for
the application

### Configuration Files

- `package.json` - The dependencies and scripts for the application.
- `quasar.config.ts` - The configuration for the Quasar Framework and the Vite build.
- `tsconfig.json` - The configuration for the TypeScript compiler. Run `pnpm exec quasar prepare` once to generate the
  `.quasar/tsconfig.json` it extends.
- `nginx.conf` - The Nginx configuration of the production image.
- The Docker image is built from `docker/frontend.Dockerfile` in the repository root. The environment variables are
  read at build time, see [Environment Variables](../environment-variables.md).

### Source Code

- `api` - The [Axios](https://axios-http.com/) client, the query keys and API services for actions
- `assets` - The images, fonts, and styles for the application.
- `boot` - Files injected into the Vue App: Vue Query, the router and a WebAssembly polyfill
- `components` - Contains our custom components.
- `composables` - Reusable Vue composition functions (filters, searches, action queries, ...)
- `css` - The global styles (`app.scss`) and the Quasar variables
- `dialogs` - The dialogs, opened with Quasar's `Dialog` plugin
- `enums` - The enum files
- `hooks` - Vue Query hooks wrapping the queries and mutations
- `layouts` - The layouts in which the pages are rendered
- `pages` - The pages. Each page has its own route.
- `router` - The router configuration
- `services` - The functions & classes used repeatedly in the application
    - `auth.ts` - Authentication functions
    - `date-formating.ts` - Date formatting: Date to String and String to Date
    - `general-formatting.ts` - Formatting helpers, e.g. bytes to a human readable size
    - `queries/` - Functions calling the API to get data (GET), one file per resource
    - `mutations/` - Functions calling the API to change data (POST, PUT, DELETE), one file per resource
    - `decoding-strategies/` - Reading MCAP, ROS 1 bag and db3 files in the browser for the previews
    - `preview-worker/` - The web worker that loads and decodes file previews
- `types` - The TypeScript types / classes
- `utils` - Small helpers
- `environment.ts` - Wrapper for the environment variables

## Design language

The UI follows [IBM Carbon](https://carbondesignsystem.com/): its colours (`bg-button-primary`, `bg-button-secondary`,
`bg-button-danger`, `button-border`) and its writing rules. Use the shared components below instead of styling Quasar
components in place; they keep dialogs, menus, drawers and toasts the same everywhere.

### Wording

- **Sentence case** for every title, button, tab, menu item, label and toast: "Create access group", "Edit metadata".
  Keep the capitals of names: Kleinkram, MCAP, ROS, Foxglove, Google Drive, CLI, UUID.
- Buttons start with a verb. The main button of a dialog repeats the verb of its title ("Delete mission?" →
  **Delete mission**). A dialog that edits something says **Save**.
- A menu item and the dialog it opens use the same words ("Edit metadata" opens "Edit metadata").
- Toasts say what happened, in the past tense, without a full stop: "Mission moved".

### Dialogs

Every dialog is a `base-dialog` (`src/dialogs/base-dialog.vue`): title, optional subtitle and tabs, content, and a
footer with Cancel and the main button.

| Size | For                                        |
| ---- | ------------------------------------------ |
| `sm` | Confirmations, e.g. delete, sign out       |
| `md` | A short form without tabs                  |
| `lg` | Dialogs with tabs, tables or several steps |

- Tabs go into the `tabs` slot as `<dialog-tabs v-model="tab">` (`components/common/dialog-tabs.vue`).
- The main button is `<dialog-action label="Save" />`; add `danger` for destructive actions
  (`components/common/dialog-action.vue`).
- A dialog that shows something without changing it has no main button and `cancel-label="Close"`.
- An error that belongs to no field goes into the error strip with `v-model:error`. For a failed request, set it to
  `getDialogError(error)` (`src/services/error-handling.ts`): the strip then shows the request ID next to the message.

### Menus

- The menu behind a ⋮ button is an `<action-menu>` (`components/common/action-menu.vue`) filled with
  `<menu-item icon="…" label="…" />` (`components/common/menu-item.vue`).
- Group the items with `<q-separator />`: open, then copy, then change, then the destructive item with `negative`
  last.
- Every item has an icon.

### Page tabs

The open tab of a page is part of its URL, so reloading, sharing the link or going Back opens the same tab.

- Tabs inside a page use `?tab=<name>` through `useRouteTab(tabs, defaultTab, options)`
  (`src/composables/use-route-tab.ts`). Names are lowercase and kebab-case: `?tab=audit-log`.
- The sections of the project, mission and actions pages are path segments (`/project/:uuid/missions`,
  `/project/:uuid/mission/:uuid/files`, `/actions/runs`).
- A click on a tab adds a history entry, so Back returns to the previous tab. Code that corrects the URL by itself
  uses `router.replace`.
- The default tab stays out of the URL. Other query parameters are kept; those that belong to one tab's content, such
  as a table's page, go into `dropOnSwitch`.
- An unknown value opens the default tab. A tab that is not available (its data is still loading, or the item has
  none) shows the default tab through `isAvailable`, and the URL keeps the requested tab, which opens once it is
  available.
- Dialogs keep their tabs out of the URL.

### Drawers

Side drawers start with `<drawer-header>` (`components/common/drawer-header.vue`): the title, an optional subtitle or
`caption` slot, an `actions` slot for buttons, and the close button.

- A drawer with a form or a task (create a template, run an action, edit a trigger) lies over the page (`overlay`), so
  the page behind it keeps its layout.
- A drawer that shows more about the page (metadata, diagnostics) takes its layout from `useSidePanelLayout(width)`
  (`composables/use-side-panel-layout.ts`): beside the page while the page keeps at least 1200px, over it on narrower
  windows.
- A drawer that lies over the page is `persistent`: Quasar closes an overlay drawer on every route change, and
  pages write filters, scopes and the current item to the URL.
- On small windows a drawer fills the screen: below 1024px (`lt.md`) for task drawers, below 600px (`xs`) for side
  panels.

### Copyable values

A value people paste elsewhere, such as a UUID, is a `<copy-value :value="uuid" />`
(`components/common/copy-value.vue`): a click on the text copies it, and the icon next to it confirms the copy.

A command, API key or URL people paste into a terminal is a `<copy-command :command="command" />`
(`components/common/copy-command.vue`): a gray monospace box with a copy button that turns into a check for a moment.
Long text stays on one line and scrolls; add `wrap` to show all of it, and `inverse` on a dark background such as the
table selection bar. The check is the confirmation, so no toast follows.

### Toasts

Use `notify.success`, `notify.info`, `notify.warning` or `notify.error` from `src/services/notify.ts` instead of
`Notify.create`. Each kind has its own icon, colour and duration; errors stay until they are dismissed. Call
`Notify.create` directly only for a toast that updates itself, such as upload progress.

When a request to the API failed, pass the error along: `notify.error(getErrorMessage(error), { error })`. The toast
then shows the request ID of the failed request, which the user quotes when reporting the problem: its first 8
characters on a chip that copies the full ID. A page that could not load its resource (`page-error-state.vue`) shows
the ID the same way, with `<request-id-chip>` (`components/common/request-id-chip.vue`). Toasts about something the
browser did (a failed copy, a missing selection) have no request and take no `error`.

## Development

Use ESLint and Prettier to format the code. The code should be formatted before committing. The code should be
linted before pushing. The code should be tested before merging.
