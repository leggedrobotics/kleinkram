# Python Setup

The `kleinkram` CLI allows you to interact with Kleinkram directly from the command line. This guide will help you get started with the CLI. While it covers core workflows, some advanced administrative features still require the web interface.

## Installation and Prerequisites

The CLI requires **Python 3.10 or later**; we test it on 3.10 to 3.14. We recommend Python 3.12 or later.

It is best practice to always install Python packages inside a virtual environment:

```bash
# Create a virtual environment using your default python version
python -m venv .venv

# Activate the virtual environment
source .venv/bin/activate
```

Once activated, you can install the CLI using `pip`:

```bash
pip install kleinkram
```

This will add the command `klein` to your PATH. You are ready to get started!

::: warning Version 0.67.0 or later
Servers from version 0.67.0 on reject older clients, since metadata fields now belong to a project. If a command fails
with `426 Upgrade Required`, upgrade the CLI and SDK:

```bash
pip install --upgrade kleinkram
```

:::

```bash
klein --help
```

## Authentication

Log in with the CLI before you use the CLI or the Python SDK. The first time, pass the address of your Kleinkram web
app, the address you open in the browser:

```bash
klein login https://datasets.example.org
```

A bare host name (`klein login datasets.example.org`) or a link to any page of the web app works too.

The server must use https. Plain `http://` addresses only work for `localhost`.

If the API of a server you saved earlier has changed, the CLI asks before it replaces that server and removes its login.
In a script, the login fails instead; run `klein host remove <name>` first.

The CLI then shows a short code such as `KQMX-TRBC` and opens the web app on the page `/cli/activate`. Sign in if
needed, check that the page shows the same code and click **Authorize CLI**. The terminal finishes the login by itself.
Codes are valid for 10 minutes.

Later, `klein login` without an address logs in to the active server again.

::: tip Copy the command from the web app
The terminal icon in the header of the web app shows the install and login commands with the address of that server
filled in.
:::

::: tip Summary

| Situation                             | What to do                                                     |
| ------------------------------------- | -------------------------------------------------------------- |
| First login on a machine              | `klein login datasets.example.org`                             |
| Log in again to the active server     | `klein login`                                                  |
| Remote machine without a browser, SSH | `klein login`; it prints the code instead of opening a browser |
| Always print the code                 | `klein login --headless`                                       |
| Script or CI job outside an action    | `klein login datasets.example.org --key "$API_KEY"`            |
| Inside a Kleinkram action             | Nothing: the action is already authenticated                   |

:::

### Alternative Authentication Methods

::: details Without a browser (SSH, robots, servers)
If the machine has no browser (for example over SSH), the CLI prints the address of the activation page and the code
instead of opening a browser. Open the page on any other device, such as your laptop or phone, and enter the code.
Pass `--headless` to always print the code:

```bash
klein login datasets.example.org --headless
```

:::

::: details API keys for scripts and CI
Create a personal API key in the web app under **Profile → API keys**, or with `klein key create` on a machine where
you are logged in. The key reaches only the projects and missions you choose, with the permission you choose; see
[API Keys](../access-control/api-keys.md).

```bash
# a key that can upload into one project, valid for 90 days
klein key create "upload script on lab PC" --project forest --permission create --expires-in 90
```

`klein login --key <API_KEY>` stores an API key for the active server instead of logging in. In a fresh environment
(for example a CI job) there is no active server yet, so give the address as well:

```bash
klein login datasets.example.org --key "$API_KEY"
```

After storing a personal key, `klein login` prints its name, what it reaches and when it expires.

Instead of `klein login`, a script can also set the server and the key as environment variables:

```bash
export KLEINKRAM_API_ENDPOINT=https://api.datasets.example.org
export KLEINKRAM_S3_ENDPOINT=https://s3.datasets.example.org
export KLEINKRAM_API_KEY=<API_KEY>
```

`KLEINKRAM_API_KEY` alone is not enough: without the two addresses it is ignored. When the addresses are set, they
win over a saved `~/.kleinkram.json` (shown as the host `action`), for this process only: the CLI does not write them
to the file, and the saved servers and logins stay as they were. While they are set, `klein login`, `klein logout`
and `klein host use/remove action` stop with an error instead of making a change the CLI would not save or use; unset
the variables first. `klein login <url>` prints both addresses, or open
`<api address>/cli/config` in a browser.

Inside an action you need none of this: the action container sets all three variables for you (see below).
:::

::: details Authentication inside Actions
Inside a Kleinkram action you don't need to run `klein login`. The action container sets `KLEINKRAM_API_KEY` (together with `KLEINKRAM_API_ENDPOINT` and `KLEINKRAM_S3_ENDPOINT`), and the CLI picks these up automatically, so commands like `klein upload` or `klein download` work out of the box.

These variables win over a saved `~/.kleinkram.json`, so an action image that ships one still talks to the server that started the action. The CLI does not write the variables to the file.

:::

::: details Choosing the OAuth provider in the CLI
The login page in the browser lists every provider the server offers. To skip the code and log in through a local
callback port with one specific provider instead, pass it explicitly:

```bash
klein login --oauth-provider github
```

Supported providers are `google`, `github`, `oidc` (the single sign-on provider of the instance) and, for local
development, `fake-oauth` (see the
[Developer Guide](../../development/getting-started.md#fake-oauth-provider)).

The callback port listens on `127.0.0.1` only, so the browser has to run on the same machine as `klein`. On a remote
machine, log in with the code instead (`klein login --headless`).
:::

### Logging Out

`klein logout` logs you out of the active server, and `klein logout --all` out of every server. It deletes the
saved login from this machine and also tells the server to end the session, so a copy of the token (for example in a
backup or on another machine) stops working as well. API keys are not logins and stay valid.

### Sessions

Every login is a session that you can see and end in the web app under **Profile → Sessions**: browsers and CLI
logins (named after the machine, e.g. `anymal-d-042`), each with when and from which address it was last used.
**Sign out** ends a session at once, for example on a lost laptop or a robot you no longer use. **Sign out all other
sessions** ends all but the current one and can revoke your personal API keys at the same time. Admins can sign out
all sessions of a user (**Access control → Users**, ⋯ menu, **Sign out all logins**), optionally together with the
user's personal API keys.
_Recent sign-ins_ below the list shows the sign-ins of your account from the last 30 days, including refused ones and
approved `klein login` codes.

| Login   | Ends after this long without use | Ends at the latest after |
| ------- | -------------------------------- | ------------------------ |
| CLI     | 30 days                          | 90 days                  |
| Browser | 7 days                           | 30 days                  |

The CLI renews its login on its own and keeps the latest token in `~/.kleinkram.json` (readable only by you). Each
renewal replaces the previous token; if an old token is used again, someone copied it, and the server ends the
session. Then run `klein login` again.

## Servers

The CLI can know several Kleinkram servers and keeps you logged in to each of them. Each `klein login <url>` adds a
server under its host name (for example `datasets.example.org`) and makes it the active one.

```bash
# list the saved servers; the active one is marked with *
klein host

# switch to a saved server
klein host use datasets.example.org

# forget a server and its login
klein host remove datasets.example.org
```

The servers, the active server and the credentials are saved in `~/.kleinkram.json`. Servers saved by older versions
of the CLI (`prod`, `dev`, `local`) keep working under their old names.

::: details Servers older than version 0.67
Older servers cannot be discovered from their address and have no login codes. Add them with the deprecated
`klein endpoint` command, giving the API and S3 addresses yourself, then log in:

```bash
klein endpoint my-instance https://api.kleinkram.example.com https://s3.kleinkram.example.com
klein login --oauth-provider github
```

`klein login` notices the older server and logs in through the browser with the chosen provider (Google if none is
given). Without a browser it prints a login address instead; open it on any device and paste the two tokens the page
shows.
:::
