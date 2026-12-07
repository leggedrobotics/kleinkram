"""
this file contains a global config and a global state object

to get the config use `get_config()`
"""

from __future__ import annotations

import json
import logging
import os
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass
from dataclasses import field
from pathlib import Path
from typing import Any
from typing import Callable
from typing import Dict
from typing import Iterator
from typing import NamedTuple
from typing import Optional
from typing import Tuple

from rich.table import Table
from rich.text import Text

from kleinkram._version import __version__
from kleinkram.discovery import canonical_url
from kleinkram.errors import EnvOverrideActive
from kleinkram.errors import HostNotFound
from kleinkram.errors import NoEndpointConfigured
from kleinkram.utils import close_matches
from kleinkram.utils import format_traceback

logger = logging.getLogger(__name__)

CONFIG_PATH = Path().home() / ".kleinkram.json"
MAX_TABLE_SIZE = 256


class Endpoint(NamedTuple):
    name: str
    api: str
    s3: str


class Credentials(NamedTuple):
    auth_token: Optional[str] = None
    refresh_token: Optional[str] = None
    api_key: Optional[str] = None


ACTION_API_KEY = "KLEINKRAM_API_KEY"
ACTION_API = "KLEINKRAM_API_ENDPOINT"
ACTION_S3 = "KLEINKRAM_S3_ENDPOINT"
ACTION_UUID = "KLEINKRAM_ACTION_UUID"


def get_running_action_uuid() -> Optional[str]:
    """
    The action this process is running inside, or None when it is not running
    inside a Kleinkram action container.
    """
    return os.getenv(ACTION_UUID)


def _get_endpoint_from_action_env_vars() -> Optional[Endpoint]:
    api = os.getenv(ACTION_API)
    s3 = os.getenv(ACTION_S3)
    if api is None or s3 is None:
        return None
    return Endpoint("action", api, s3)


def _get_api_key_from_action_env_vars() -> Optional[str]:
    return os.getenv(ACTION_API_KEY)


def _get_env_override() -> Optional[Tuple[Endpoint, Optional[Credentials]]]:
    """\
    the server (and API key) given by the environment, or None

    The API key alone does not say which server it belongs to and is ignored.
    """
    endpoint = _get_endpoint_from_action_env_vars()
    if endpoint is None:
        return None
    api_key = _get_api_key_from_action_env_vars()
    return endpoint, Credentials(api_key=api_key) if api_key is not None else None


@dataclass(frozen=True)
class EnvOverride:
    """\
    what the environment replaced in a loaded config, so that saving the
    config writes back what was there before instead of the environment
    """

    name: str
    previous_selected_endpoint: Optional[str]
    previous_endpoint: Optional[Endpoint]
    previous_credentials: Optional[Credentials]


@dataclass
class Config:
    version: str = __version__
    selected_endpoint: Optional[str] = None
    endpoints: Dict[str, Endpoint] = field(default_factory=dict)
    endpoint_credentials: Dict[str, Credentials] = field(default_factory=dict)
    # set when KLEINKRAM_* environment variables override this config; never saved
    env_override: Optional[EnvOverride] = field(default=None, compare=False, repr=False)

    @property
    def has_endpoint(self) -> bool:
        return self.selected_endpoint is not None and self.selected_endpoint in self.endpoints

    @property
    def endpoint(self) -> Endpoint:
        if self.selected_endpoint is None or self.selected_endpoint not in self.endpoints:
            raise NoEndpointConfigured()
        return self.endpoints[self.selected_endpoint]

    @endpoint.setter
    def endpoint(self, value: Endpoint) -> None:
        if self.selected_endpoint is None:
            raise NoEndpointConfigured()
        self.endpoints[self.selected_endpoint] = value

    @property
    def credentials(self) -> Optional[Credentials]:
        if self.selected_endpoint is None:
            return None
        return self.endpoint_credentials.get(self.selected_endpoint)

    @credentials.setter
    def credentials(self, value: Credentials) -> None:
        if self.selected_endpoint is None:
            raise NoEndpointConfigured()
        self.endpoint_credentials[self.selected_endpoint] = value


def _apply_env_override(config: Config) -> Config:
    """\
    let KLEINKRAM_API_ENDPOINT, KLEINKRAM_S3_ENDPOINT and KLEINKRAM_API_KEY
    win over the saved config, for this process only
    """
    override = _get_env_override()
    if override is None:
        return config
    endpoint, credentials = override
    config.env_override = EnvOverride(
        name=endpoint.name,
        previous_selected_endpoint=config.selected_endpoint,
        previous_endpoint=config.endpoints.get(endpoint.name),
        previous_credentials=config.endpoint_credentials.get(endpoint.name),
    )
    config.endpoints[endpoint.name] = endpoint
    if credentials is None:
        config.endpoint_credentials.pop(endpoint.name, None)
    else:
        config.endpoint_credentials[endpoint.name] = credentials
    config.selected_endpoint = endpoint.name
    logger.info(f"using the server {endpoint.api} from {ACTION_API} instead of the saved config")
    return config


def refuse_with_env_override(config: Config, command: str) -> None:
    """\
    stop commands that change the saved login while the environment overrides
    it: they would report success but their change would not be saved
    """
    if config.env_override is not None:
        raise EnvOverrideActive(command)


def _without_env_override(config: Config) -> Config:
    """the config as it was before the environment overrode it (see `_apply_env_override`)"""
    override = config.env_override
    if override is None:
        return config
    endpoints = dict(config.endpoints)
    credentials = dict(config.endpoint_credentials)
    endpoints.pop(override.name, None)
    credentials.pop(override.name, None)
    if override.previous_endpoint is not None:
        endpoints[override.name] = override.previous_endpoint
    if override.previous_credentials is not None:
        credentials[override.name] = override.previous_credentials
    selected = config.selected_endpoint
    if selected == override.name:
        selected = override.previous_selected_endpoint
    if selected is not None and selected not in endpoints:
        # the previously selected host was removed while the override was active
        selected = next(iter(endpoints), None)
    return Config(config.version, selected, endpoints, credentials)


def _config_to_dict(config: Config) -> Dict[str, Any]:
    config = _without_env_override(config)
    return {
        "version": config.version,
        "endpoints": {key: value._asdict() for key, value in config.endpoints.items()},
        "endpoint_credentials": {key: value._asdict() for key, value in config.endpoint_credentials.items()},
        "selected_endpoint": config.selected_endpoint,
    }


def _config_from_dict(dct: Dict[str, Any]) -> Config:
    return Config(
        dct["version"],
        dct.get("selected_endpoint"),
        {key: Endpoint(**value) for key, value in dct["endpoints"].items()},
        {key: Credentials(**value) for key, value in dct["endpoint_credentials"].items()},
    )


def _safe_config_write(config: Config, path: Path, tmp_dir: Optional[Path] = None) -> None:
    # the temporary file must be on the same file system as the config, else
    # `os.replace` fails (e.g. /tmp on tmpfs); mkstemp creates it with 0600
    fd, temp_path = tempfile.mkstemp(dir=tmp_dir or path.parent, prefix=f".{path.name}.")
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(_config_to_dict(config), f)
        os.replace(temp_path, path)
    except BaseException:
        if os.path.exists(temp_path):
            os.unlink(temp_path)
        raise


def _unsafe_config_write(config: Config, path: Path) -> None:
    # the file holds tokens: readable only by the user
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(_config_to_dict(config), f)
    os.chmod(path, 0o600)


def save_config(config: Config, path: Path = CONFIG_PATH) -> None:
    try:
        _safe_config_write(config, path)
    except Exception as e:
        logger.debug(f"failed to safe write config {format_traceback(e)}")
        _unsafe_config_write(config, path)


def _load_config_if_compatible(path: Path) -> Optional[Config]:
    if not path.exists():
        return None
    with open(path, "r") as f:
        try:
            dct = json.load(f)

            migrated = False
            for key, value in dct.get("endpoints", {}).items():
                if "s3" in value and "minio.datasets." in value["s3"]:
                    value["s3"] = value["s3"].replace("minio.datasets.", "s3.datasets.")
                    migrated = True

            config = _config_from_dict(dct)
            if migrated:
                save_config(config, path)
            return config
        except Exception:
            return None


def _load_config(*, path: Path = CONFIG_PATH) -> Config:
    config = _load_config_if_compatible(path)
    if config is None:
        return Config()
    return config


LOADED_CONFIGS: Dict[Path, Config] = {}


def get_config(path: Path = CONFIG_PATH) -> Config:
    if path not in LOADED_CONFIGS:
        LOADED_CONFIGS[path] = _apply_env_override(_load_config(path=path))
    return LOADED_CONFIGS[path]


@contextmanager
def config_file_lock(path: Path = CONFIG_PATH) -> Iterator[None]:
    """\
    serialize read-modify-write of the config file across `klein` processes

    Needed for refresh token rotation: two processes refreshing at the same time
    must not overwrite each other's newer token. Without `fcntl` (Windows) this
    is a no-op; the server's grace period covers the remaining race.
    """
    try:
        import fcntl
    except ImportError:  # pragma: no cover - Windows
        yield
        return

    lock_path = path.with_name(path.name + ".lock")
    fd = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        fcntl.flock(fd, fcntl.LOCK_UN)
        os.close(fd)


def update_saved_credentials(
    name: str,
    update: Callable[[Optional[Credentials]], Optional[Credentials]],
    path: Path = CONFIG_PATH,
) -> Optional[Credentials]:
    """\
    change the saved credentials of one endpoint based on what is on disk now

    Re-reads the file under the lock, so changes another process made to other
    endpoints (or a newer token for this one) are kept. Returns the new value.
    """
    with config_file_lock(path):
        on_disk = _load_config(path=path)
        new = update(on_disk.endpoint_credentials.get(name))
        if new is None:
            on_disk.endpoint_credentials.pop(name, None)
        else:
            on_disk.endpoint_credentials[name] = new
        save_config(on_disk, path)
    loaded = LOADED_CONFIGS.get(path)
    if loaded is not None:
        if new is None:
            loaded.endpoint_credentials.pop(name, None)
        else:
            loaded.endpoint_credentials[name] = new
    return new


def _refuse_changing_overridden_host(config: Config, name: str, command: str) -> None:
    # the saved host with this name (if any) is hidden by the environment, and
    # saving would undo the change
    if config.env_override is not None and name == config.env_override.name:
        raise EnvOverrideActive(command)


def select_endpoint(config: Config, name: str, path: Path = CONFIG_PATH) -> None:
    _refuse_changing_overridden_host(config, name, "host use")
    if name not in config.endpoints:
        raise HostNotFound(name=f"'{name}'", suggestions=close_matches(name, config.endpoints))
    config.selected_endpoint = name
    save_config(config, path)


def add_endpoint(config: Config, endpoint: Endpoint, path: Path = CONFIG_PATH) -> None:
    config.endpoints[endpoint.name] = endpoint
    config.selected_endpoint = endpoint.name
    save_config(config, path)


def remove_endpoint(config: Config, name: str, path: Path = CONFIG_PATH) -> None:
    _refuse_changing_overridden_host(config, name, "host remove")
    if name not in config.endpoints:
        raise HostNotFound(name=f"'{name}'", suggestions=close_matches(name, config.endpoints))
    del config.endpoints[name]
    config.endpoint_credentials.pop(name, None)
    if config.selected_endpoint == name:
        config.selected_endpoint = next(iter(config.endpoints), None)
    save_config(config, path)


def find_endpoint_by_api(config: Config, api: str) -> Optional[str]:
    """name of a saved endpoint with this API address, so a new login keeps its name"""
    wanted = canonical_url(api)
    for name, endpoint in config.endpoints.items():
        if canonical_url(endpoint.api) == wanted:
            return name
    return None


def check_config_compatibility(path: Path = CONFIG_PATH) -> bool:
    """\
    returns `False` if config file exists but is not compatible with the current version

    TODO: add more sophisticated version checking
    """
    if not path.exists():
        return True
    config = _load_config_if_compatible(path)
    return config is not None


def _credentials_label(credentials: Optional[Credentials]) -> str:
    if credentials is None:
        return "not logged in"
    if credentials.api_key is not None:
        return "API key"
    return "logged in"


def endpoint_table(config: Config, title: str = "Kleinkram Hosts") -> Table:
    table = Table(title=title)
    table.add_column("Host", style="cyan")
    table.add_column("API", style="cyan")
    table.add_column("S3", style="cyan")
    table.add_column("Login")

    for name, endpoint in config.endpoints.items():
        display_name = Text(f"* {name}", style="bold yellow") if name == config.selected_endpoint else Text(f"  {name}")
        table.add_row(
            display_name,
            endpoint.api,
            endpoint.s3,
            _credentials_label(config.endpoint_credentials.get(name)),
        )
    return table


@dataclass
class SharedState:
    log_file: Optional[Path] = None
    verbose: bool = False
    debug: bool = False
    max_table_size: int = MAX_TABLE_SIZE


SHARED_STATE = SharedState()


def get_shared_state() -> SharedState:
    return SHARED_STATE
