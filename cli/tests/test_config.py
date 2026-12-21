from __future__ import annotations

import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock

import pytest

import kleinkram.config
from kleinkram.config import ACTION_API
from kleinkram.config import ACTION_API_KEY
from kleinkram.config import ACTION_S3
from kleinkram.config import Config
from kleinkram.config import Credentials
from kleinkram.config import Endpoint
from kleinkram.config import _load_config
from kleinkram.config import _load_config_if_compatible
from kleinkram.config import add_endpoint
from kleinkram.config import check_config_compatibility
from kleinkram.config import endpoint_table
from kleinkram.config import find_endpoint_by_api
from kleinkram.config import get_config
from kleinkram.config import get_shared_state
from kleinkram.config import remove_endpoint
from kleinkram.config import save_config
from kleinkram.config import select_endpoint
from kleinkram.errors import EnvOverrideActive
from kleinkram.errors import NoEndpointConfigured

CONFIG_FILENAME = ".kleinkram.json"


TEST_API_KEY = "test_key"
TEST_API = "test_api"
TEST_S3 = "test_s3"


@pytest.fixture()
def set_api_key_env(monkeypatch):
    with mock.patch.dict(os.environ, clear=True):
        envvars = {ACTION_API_KEY: TEST_API_KEY}
        for k, v in envvars.items():
            monkeypatch.setenv(k, v)
        yield  # This is the magical bit which restore the environment after


@pytest.fixture()
def set_endpoint_env(monkeypatch):
    with mock.patch.dict(os.environ, clear=True):
        envvars = {ACTION_API: TEST_API, ACTION_S3: TEST_S3}
        for k, v in envvars.items():
            monkeypatch.setenv(k, v)
        yield  # This is the magical bit which restore the environment after


@pytest.fixture(autouse=True)
def isolated_config_cache(monkeypatch):
    # tests set KLEINKRAM_* variables: a config loaded with them must not stay
    # cached for the tests that run after this file
    monkeypatch.setattr(kleinkram.config, "LOADED_CONFIGS", {})


@pytest.fixture
def config_path():
    with TemporaryDirectory() as tmpdir:
        yield Path(tmpdir) / CONFIG_FILENAME


def test_load_config_if_compatible_with_invalid_config(config_path):
    with open(config_path, "w") as f:
        f.write("this is not a valid config")
    assert _load_config_if_compatible(config_path) is None


def test_load_config_default(config_path):
    config = _load_config(path=config_path)

    assert not config_path.exists()
    assert Config() == config

    assert config.endpoint_credentials == {}
    # there is no built-in server
    assert config.selected_endpoint is None
    assert config.endpoints == {}
    assert not config.has_endpoint
    assert config.credentials is None
    with pytest.raises(NoEndpointConfigured):
        _ = config.endpoint


def test_load_default_config_with_env_var_api_key_only(config_path, set_api_key_env):
    assert set_api_key_env is None

    # an API key alone does not say which server it belongs to
    config = get_config(path=config_path)
    assert config.endpoint_credentials == {}


def test_load_default_config_with_env_var_api_key_specified(config_path, set_api_key_env, monkeypatch):
    assert set_api_key_env is None
    monkeypatch.setenv(ACTION_API, TEST_API)
    monkeypatch.setenv(ACTION_S3, TEST_S3)

    config = get_config(path=config_path)

    creds = config.endpoint_credentials[config.selected_endpoint]
    assert creds.auth_token is None
    assert creds.refresh_token is None
    assert creds.api_key == TEST_API_KEY

    assert not config_path.exists()


def test_load_default_config_with_env_var_endpoints_specified(config_path, set_endpoint_env):
    assert set_endpoint_env is None
    config = get_config(path=config_path)

    assert config.selected_endpoint == "action"
    assert config.endpoint == Endpoint("action", TEST_API, TEST_S3)

    assert not config_path.exists()


def _save_logged_in_config(config_path: Path) -> Config:
    saved = Config()
    add_endpoint(saved, Endpoint("prod", "https://api.example.org", "https://s3.example.org"), path=config_path)
    saved.credentials = Credentials(auth_token="auth", refresh_token="refresh")
    save_config(saved, path=config_path)
    return saved


def test_env_vars_override_saved_config(config_path, set_api_key_env, monkeypatch):
    saved = _save_logged_in_config(config_path)
    monkeypatch.setenv(ACTION_API, TEST_API)
    monkeypatch.setenv(ACTION_S3, TEST_S3)

    config = get_config(path=config_path)

    assert config.selected_endpoint == "action"
    assert config.endpoint == Endpoint("action", TEST_API, TEST_S3)
    assert config.credentials == Credentials(api_key=TEST_API_KEY)
    # the saved file is not changed
    assert _load_config(path=config_path) == saved


def test_env_vars_without_api_key_override_saved_credentials(config_path, set_endpoint_env):
    _save_logged_in_config(config_path)

    config = get_config(path=config_path)

    assert config.endpoint == Endpoint("action", TEST_API, TEST_S3)
    # the saved login belongs to another server
    assert config.credentials is None


def test_api_key_env_var_alone_does_not_override_saved_config(config_path, set_api_key_env):
    saved = _save_logged_in_config(config_path)

    config = get_config(path=config_path)

    assert config == saved
    assert config.env_override is None


def test_saving_overridden_config_does_not_write_env_vars(config_path, set_api_key_env, monkeypatch):
    saved = _save_logged_in_config(config_path)
    # a saved host that happens to have the same name as the override
    add_endpoint(saved, Endpoint("action", "https://old.example.org", "https://s3.old.example.org"), path=config_path)
    saved.credentials = Credentials(api_key="old-key")
    select_endpoint(saved, "prod", path=config_path)
    monkeypatch.setenv(ACTION_API, TEST_API)
    monkeypatch.setenv(ACTION_S3, TEST_S3)

    config = get_config(path=config_path)
    add_endpoint(config, Endpoint("other", "https://other.example.org", "https://s3.other.example.org"), path=config_path)

    on_disk = _load_config(path=config_path)
    assert on_disk.endpoints["action"] == Endpoint("action", "https://old.example.org", "https://s3.old.example.org")
    assert on_disk.endpoint_credentials["action"] == Credentials(api_key="old-key")
    assert on_disk.endpoint_credentials["prod"] == Credentials(auth_token="auth", refresh_token="refresh")
    # a choice made while the override is active is saved
    assert on_disk.selected_endpoint == "other"


def test_saving_overridden_config_keeps_saved_selection(config_path, set_api_key_env, monkeypatch):
    saved = _save_logged_in_config(config_path)
    monkeypatch.setenv(ACTION_API, TEST_API)
    monkeypatch.setenv(ACTION_S3, TEST_S3)

    config = get_config(path=config_path)
    save_config(config, path=config_path)

    assert _load_config(path=config_path) == saved


def test_save_and_load_config(config_path):
    config = Config(version="foo")

    assert not config_path.exists()
    with mock.patch.object(kleinkram.config.logger, "debug") as mock_debug:
        save_config(config, path=config_path)
        mock_debug.assert_not_called()

    assert config_path.exists()
    loaded_config = _load_config(path=config_path)
    assert loaded_config == config


def test_save_and_load_config_when_tmpfile_fails(config_path):
    config = Config(version="foo")

    assert not config_path.exists()
    with (
        mock.patch("tempfile.mkstemp", side_effect=Exception),
        mock.patch.object(kleinkram.config.logger, "debug") as mock_debug,
    ):
        save_config(config, path=config_path)
        mock_debug.assert_called_once()

    assert config_path.exists()
    loaded_config = _load_config(path=config_path)
    assert loaded_config == config


def test_get_config_default(config_path):
    config = get_config(path=config_path)

    assert not config_path.exists()
    assert Config() == config
    assert config is get_config(path=config_path)


def test_get_config_after_save(config_path):
    config = get_config(path=config_path)
    config.version = "foo"
    save_config(config, path=config_path)

    assert config is get_config(path=config_path)


def test_get_shared_state():
    state = get_shared_state()
    assert state is get_shared_state()


def test_select_endpoint(config_path):
    config = get_config(path=config_path)
    save_config(config, path=config_path)
    assert config.selected_endpoint is None
    assert config == _load_config(path=config_path)

    config.endpoints["prod"] = Endpoint("prod", "api", "s3")

    # select existing endpoint
    select_endpoint(config, "prod", path=config_path)
    assert config.selected_endpoint == "prod"
    assert config == _load_config(path=config_path)

    with pytest.raises(ValueError):
        select_endpoint(config, "foo", path=config_path)


def test_add_endpoint(config_path):
    config = get_config(path=config_path)
    save_config(config, path=config_path)
    assert config.selected_endpoint is None

    with pytest.raises(ValueError):
        select_endpoint(config, "foo", path=config_path)

    ep = Endpoint("foo", "api", "s3")
    add_endpoint(config, ep, path=config_path)
    assert config.selected_endpoint == "foo"
    assert config.endpoint == ep
    assert config == _load_config(path=config_path)

    add_endpoint(config, Endpoint("dev", "dev-api", "dev-s3"), path=config_path)
    assert config.selected_endpoint == "dev"
    select_endpoint(config, "foo", path=config_path)
    assert config.selected_endpoint == "foo"


def test_remove_endpoint(config_path):
    config = get_config(path=config_path)
    add_endpoint(config, Endpoint("a", "api-a", "s3-a"), path=config_path)
    add_endpoint(config, Endpoint("b", "api-b", "s3-b"), path=config_path)
    config.credentials = kleinkram.config.Credentials(api_key="key")
    assert config.selected_endpoint == "b"

    remove_endpoint(config, "b", path=config_path)
    assert "b" not in config.endpoints
    assert "b" not in config.endpoint_credentials
    assert config.selected_endpoint == "a"

    remove_endpoint(config, "a", path=config_path)
    assert config.selected_endpoint is None
    assert config == _load_config(path=config_path)

    with pytest.raises(ValueError):
        remove_endpoint(config, "a", path=config_path)


def test_find_endpoint_by_api():
    config = Config(endpoints={"prod": Endpoint("prod", "https://api.example.org", "s3")})
    assert find_endpoint_by_api(config, "https://api.example.org/") == "prod"
    assert find_endpoint_by_api(config, "https://other.example.org") is None


def test_load_config_written_by_older_cli(config_path):
    # older CLIs saved the built-in servers; they stay usable
    with open(config_path, "w") as f:
        f.write(
            '{"version": "0.66.0", "selected_endpoint": "prod", '
            '"endpoints": {"prod": {"name": "prod", "api": "https://api.example.org", "s3": "https://s3.example.org"}}, '
            '"endpoint_credentials": {}}'
        )
    config = _load_config(path=config_path)
    assert config.endpoint == Endpoint("prod", "https://api.example.org", "https://s3.example.org")


def test_endpoint_table():
    config = Config(
        selected_endpoint="a",
        endpoints={"a": Endpoint("a", "api-a", "s3-a"), "b": Endpoint("b", "api-b", "s3-b")},
    )
    table = endpoint_table(config)

    assert [c.header for c in table.columns] == ["Host", "API", "S3", "Login"]
    assert len(table.rows) == 2


def test_check_config_compatiblity(config_path):
    assert check_config_compatibility(path=config_path)
    with open(config_path, "w") as f:
        f.write("foo")  # invalid config
    assert not check_config_compatibility(path=config_path)


@pytest.mark.parametrize("command", ["login", "logout"])
def test_login_and_logout_refuse_while_env_vars_override_config(config_path, set_api_key_env, monkeypatch, command):
    from typer.testing import CliRunner

    import kleinkram.auth
    import kleinkram.cli.app
    from kleinkram.cli.app import app

    saved = _save_logged_in_config(config_path)
    monkeypatch.setenv(ACTION_API, TEST_API)
    monkeypatch.setenv(ACTION_S3, TEST_S3)
    config = get_config(path=config_path)
    monkeypatch.setattr(kleinkram.auth, "get_config", lambda: config)
    monkeypatch.setattr(kleinkram.cli.app, "get_config", lambda: config)

    args = [command, "--key", "new-key"] if command == "login" else [command]
    result = CliRunner().invoke(app, args)

    assert isinstance(result.exception, EnvOverrideActive)
    assert f"klein {command}" in str(result.exception)
    assert _load_config(path=config_path) == saved


def test_removing_the_selected_host_while_env_vars_override_config(config_path, set_endpoint_env):
    saved = _save_logged_in_config(config_path)
    add_endpoint(saved, Endpoint("staging", "https://api.staging.org", "https://s3.staging.org"), path=config_path)
    select_endpoint(saved, "prod", path=config_path)

    config = get_config(path=config_path)
    remove_endpoint(config, "prod", path=config_path)

    on_disk = _load_config(path=config_path)
    assert "prod" not in on_disk.endpoints
    # the removed host is not selected again once the variables are unset
    assert on_disk.selected_endpoint == "staging"


@pytest.mark.parametrize("change", [select_endpoint, remove_endpoint])
def test_changing_the_overridden_host_is_refused(config_path, set_endpoint_env, change):
    saved = _save_logged_in_config(config_path)
    add_endpoint(saved, Endpoint("action", "https://old.example.org", "https://s3.old.example.org"), path=config_path)

    config = get_config(path=config_path)
    with pytest.raises(EnvOverrideActive):
        change(config, "action", path=config_path)

    assert _load_config(path=config_path) == saved
