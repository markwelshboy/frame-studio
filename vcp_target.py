"""Read the named-target VCP config once, without changing its active target."""
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re

# Match pod-runtime/bin/vcp_targets.py's named-target connection format.
_OPTIONS_WITH_VALUE = frozenset(
    '-B -b -c -D -E -e -F -I -i -J -L -l -m -O -o -p -Q -R -S -W -w'.split()
)
_NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9._-]*')


def normalize_ssh(value):
    """Canonicalize both options-first and legacy destination-first VCP argv."""
    if not isinstance(value, list) or not value or not all(
        isinstance(x, str) and x and '\x00' not in x for x in value
    ):
        raise ValueError('VCP SSH arguments must be a nonempty list of strings')
    options, destination = [], None
    i = 0
    while i < len(value):
        arg = value[i]
        i += 1
        if arg == '--':
            if destination is not None or i + 1 != len(value):
                raise ValueError('VCP SSH config must contain exactly one destination')
            destination = value[i]
            i += 1
        elif arg.startswith('-') and arg != '-':
            options.append(arg)
            if arg in _OPTIONS_WITH_VALUE:
                if i >= len(value):
                    raise ValueError(f'VCP SSH option {arg} requires a value')
                options.append(value[i])
                i += 1
        else:
            if destination is not None:
                raise ValueError('VCP SSH config must not contain a remote command')
            destination = arg
    if not destination or destination.startswith('-') or any(c.isspace() for c in destination):
        raise ValueError('Invalid VCP SSH destination')
    return (*options, destination)


@dataclass(frozen=True)
class TargetSnapshot:
    name: str
    ssh: tuple[str, ...]
    pod_id: str | None
    provider: str | None

    @property
    def endpoint(self):
        port = None
        i = 0
        while i < len(self.ssh) - 1:
            arg = self.ssh[i]
            i += 1
            if arg in _OPTIONS_WITH_VALUE:
                value = self.ssh[i]
                i += 1
                if arg == '-p':
                    port = value
            elif arg.startswith('-p') and len(arg) > 2:
                port = arg[2:]
        return self.ssh[-1] + (f':{port}' if port else '')

    @property
    def label(self):
        return f'VCP {self.name} (pinned: {self.endpoint})'

    def public(self):
        # Do not expose the SSH argv, identity paths, or other connection options.
        return {'name': self.name, 'pod_id': self.pod_id, 'provider': self.provider,
                'endpoint': self.endpoint}


def snapshot(selection='active', *, config=None):
    path = Path(config if config is not None else os.environ.get(
        'VCP_CONFIG', '~/.config/vcp/config.json')).expanduser()
    try:
        cfg = json.loads(path.read_text(encoding='utf-8'))
    except (OSError, ValueError) as exc:
        raise ValueError(f'Cannot read VCP config {path}: {exc}') from exc
    if not isinstance(cfg, dict):
        raise ValueError('Invalid VCP config: expected a JSON object')
    name = cfg.get('active_target') if selection == 'active' else selection
    if not isinstance(name, str) or not _NAME.fullmatch(name):
        raise ValueError("No valid VCP target selected; run 'vcp target NAME' or specify --vcp-target NAME")
    targets = cfg.get('targets')
    entry = targets.get(name) if isinstance(targets, dict) else None
    if not isinstance(entry, dict):
        raise ValueError(f'Unknown VCP target: {name}')
    return TargetSnapshot(name, normalize_ssh(entry.get('ssh')),
                          str(entry['pod_id']) if entry.get('pod_id') else None,
                          str(entry['provider']) if entry.get('provider') else None)
