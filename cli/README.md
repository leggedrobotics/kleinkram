# Kleinkram: CLI

Install the package

```bash
pip install kleinkram
```

Log in to your Kleinkram server, using the address of its web app

```bash
klein login https://datasets.example.org
```

## Usage

Here are some basic examples of how to use the CLI.

### Listing Files

To list all files in a mission:

```bash
klein file list -p project-name -m mission-name
```

### Uploading Files

To upload all `*.bag` files in the current directory to a mission:

```bash
klein upload -p project-name -m mission-name *.bag
```

If you would like to create a new mission on upload use the `--create` flag.

### Downloading Files

To download all files from a mission and save them `out`:

```bash
klein download -p project-name -m mission-name --dest out
```

You can additionally specify filenames or ids if you only want to download specific files.

Instead of downloading files from a specified mission you can download arbitrary files by specifying their ids:

```bash
klein download --dest out *id1* *id2* *id3*
```

For more information consult the [documentation](https://kleinkram.dev/usage/python/setup).

## Development

Clone the repo

```bash
git clone git@github.com:leggedrobotics/kleinkram.git
cd kleinkram/cli
```

Setup the environment

```bash
python3.10 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip # --group needs pip 25.1
pip install -e . --group dev
```

Install `pre-commit` hooks

```bash
pre-commit install
```

Run the CLI

```bash
klein --help
```

### Run Tests
to run the unit tests (offline, they never use your `~/.kleinkram.json`):
```bash
pytest tests
```
to also run the end-to-end tests:
```bash
pytest tests --run-e2e
```
The end-to-end tests need the testing stack running on this machine and the files that
`cli/tests/generate_test_data.py` creates in `cli/tests/data`. They log in to `http://localhost:3000` by
themselves (`KLEINKRAM_E2E_URL` for another port). See `docs/development/testing/getting-started.md`.
