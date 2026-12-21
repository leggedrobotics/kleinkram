# Kleinkram CLI / Python Package

Kleinkram can also be used via a command line interface (CLI) or a python package.
This offers an easy way to interact with the platform in a programmatic way.
In particular this can be used to upload and download files, create projects and missions, and run actions.
The development of the CLI and Python package is done in the `cli` directory.
For instructions on how to set up the python environment, see the [User Guide](../../usage/python/setup.md).

## Usage

If you wish to use the CLI follow the [Getting Started](../../usage/python/cli.md) guide.

## Development Setup

First you need to follow the steps described in the [Getting Started (For Developers)](../getting-started.md) guide.

Next make sure to navigate to the `/cli` directory of repository.
Now set up a `python3.10` virtual environment and install the CLI with its `dev` dependency group (needs pip 25.1 or
newer):

```bash
python3.10 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip
pip install -e . --group dev
```

At this point you can already run the CLI locally:

```bash
klein --help
```

To use it with your local stack, add the local server and log in as one of the fake users:

```bash
klein login http://localhost:3000 --oauth-provider fake-oauth --user 1
```

To test the local CLI against another server, log in to it with its address and switch between the servers with
`klein host`:

```bash
klein login https://datasets.example.org
klein host                 # list the saved servers
klein host use localhost:3000
```

If you want you can also run the CLI as a module which should be functionally equivalent to the above command:

```
python -m kleinkram
klein # same as above
```

## Server Discovery

`klein login <url>` needs only the address of the web app. `kleinkram/discovery.py` finds the rest:

1. It normalizes the address: a missing scheme means https (http for `localhost`), and any path is dropped, so a link
   to any page of the web app works.
2. It reads `<web app>/.well-known/kleinkram.json`, which names the API (`apiUrl`). The web app's build writes this
   file from `BACKEND_URL` (see the `kleinkram-well-known` plugin in `frontend/quasar.config.ts`).
3. It reads `GET <api>/cli/config` (`backend/src/endpoints/cli/cli.controller.ts`), which returns the web app, API and
   S3 addresses, the server and minimum CLI version and the login options. If step 2 found nothing, the given address
   is tried as the API address. An answer only counts if its `apiUrl` is the address that was asked (as in RFC 8414,
   section 3.3); if it names another API, that one is asked instead and must confirm its address. Redirects to another
   origin are not followed here. This way no server can change the S3 address saved for another one.
4. It saves the server in `~/.kleinkram.json` and makes it the active one. A server whose API is already saved keeps its
   name. A new one is named after its web app if that is the address the user entered or if the web app's
   `kleinkram.json` names this API; otherwise after the API's host. A saved name only gets a different API if the user
   confirms it; without a terminal, the login fails.

Every address it uses must be https, including the ones the server announces and redirects to; plain http is only
accepted for `localhost`. Servers older than 0.67 have no `/cli/config`; add them with
`klein endpoint <name> <api-url> <s3-url>`.

## Project Structure

The `/cli` folder is structured as a python package using the [flat layout](https://packaging.python.org/en/latest/discussions/src-layout-vs-flat-layout/).
Which means the layout looks something like this:

```
cli/
├── README.md
├── pyproject.toml
├── ...
├── kleinkram/
│   ├── __init__.py
│   ├── __main__.py
│   ├── main.py
│   └── ...
├── tests/
│   ├── __init__.py
│   └── ...
└── scripts/
    └── ...
```

- The `kleinkram` module contains the actual implementation of the CLI.
- The `tests` module contains the tests for the CLI, we use the `pytest` framework for this. Fixtures live in
  `tests/conftest.py` and `tests/backend_fixtures.py`. `pytest tests` runs the unit tests offline; the end-to-end tests
  need the testing stack and `--run-e2e`, see [Testing](/development/testing/getting-started#cli-tests).
- The `scripts` folder contains scripts for manual testing; they are not part of the package.

### Packaging

`cli/pyproject.toml` holds the package metadata ([PEP 621](https://peps.python.org/pep-0621/)), the dependencies with
their supported version ranges and the `dev` dependency group ([PEP 735](https://peps.python.org/pep-0735/)). The
package is built with [hatchling](https://hatch.pypa.io/latest/config/build/); the wheel contains only the `kleinkram`
package:

```bash
pip install build
python -m build          # writes the sdist and the wheel to dist/
```

The same file configures ruff (lint and import order), mypy and pytest. Formatting is configured for the whole
repository in the root `pyproject.toml`. `mypy kleinkram` in `cli/` type-checks the package; the CLI tests in CI run it
before the tests.

`scripts/version.mjs` keeps `version` in step with the npm packages. On pushes to `dev`, `.github/scripts/release.py
--dev` appends `-dev<timestamp>` to it before the build, which PyPI shows as `<version>.dev<timestamp>`.

### Source Code

Let's take a closer look at the `kleinkram` module. A non-exhaustive list of the most important files and folders is given below:

#### `__init__.py`

Here we expose all the public functions that can be used if the cli is used as a python package.

#### `__main__.py`

This is the main entry point of the CLI.

#### `main.py`

This contains the `main` function that is called by `__main__.py`. If you wish to embed the CLI into another application you should import this `main` function.

#### `core.py`

Contains all the highlevel functions that interact with the backend.

#### `wrappers.py`

The public Python API. These functions accept names or ids, paths and patterns and convert them to the internal
representation before calling `core.py`. `__init__.py` re-exports them.

#### `models.py`

Contains python representations for objects that also exist on the backend.

#### `errors.py`

Contains custom exceptions that are raised by the `kleinkram` package.

#### `api/`

In this folder we have all the bindings for the kleinkram API. This includes:

- `client.py` implementation of an authenticated HTTP client (we use [`httpx`](https://www.python-httpx.org/) as a HTTP framework).
- `pagination.py` wrapper around the HTTP client that supports paginated requests via generators.
- `deser.py` deserialization of the API responses (serialization should also go here).
- `routes.py` all the api routes and low level functions that interact with those endpoints
- `query.py` abstractions for specificying resources on the backend (e.g. querying projects, missions and files)
- `pagination.py` reads the paginated API routes page by page.
- `retry.py` which HTTP errors are retried and how long to wait between attempts.
- `mcap_index.py`, `mcap_summary.py`, `mcap_filter.py` and `range_reader.py` reading the index of an MCAP file over HTTP
  range requests, used to inspect an MCAP and to download part of it.
- `file_transfer.py` implementation of the uploading and downloading. For the uploads we use [`boto3`](https://boto3.amazonaws.com/v1/documentation/api/latest/index.html) to interact with the S3 compatible storage.

#### `cli/`

Here we have all the code related to the different cli commands.
Each command is mostly a wrapper around the `kleinkram` package with some addition argument parsing and input validation.

- `app.py` contains the [`typer`](https://typer.tiangolo.com/) application that is used to define the CLI. We also implement the simpler cli commands directly in this file
- `error_handling` contains a wrapper of the default `typer.Typer` class that adds error handling to the CLI.
- `_*.py` are the different sub commands that are too complex to keep in a single file.
