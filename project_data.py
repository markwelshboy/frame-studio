"""Private project assets and the one-time v0.1 migration."""
import json
import os
from pathlib import Path
import tempfile
import zipfile

BASES = ('A_front', 'B_left', 'C_right', 'D_rear')
REQUIRED = (
    'scene/spa_v24.blend', 'scene/camera_metadata.json', 'scene/room.json',
    *(f'prompts/prompt_{base}.txt' for base in BASES),
    *(f'workflows/qwen21_spa_v24_{base}{suffix}.json'
      for base in BASES for suffix in ('', '_api')),
)
OPTIONAL = ('scene/README.md',)
BROWSER = 'browser_assets.json'
MAX_FILE_SIZE = 128 * 1024 * 1024

def default_data():
    xdg = Path(os.environ.get('XDG_DATA_HOME') or Path.home()/'.local/share')
    return Path(os.environ.get('FRAME_STUDIO_DATA_DIR') or xdg/'frame-studio/spa-v24')

def extract_browser_assets(html):
    """Decode the old inline JSON declarations, without executing JavaScript."""
    decoder = json.JSONDecoder()
    i = html.index('const ASSETS=') + len('const ASSETS=')
    result = {}
    for key, delimiter in (('assets', ',MESH='), ('mesh', ',META='), ('metadata', ';')):
        result[key], end = decoder.raw_decode(html, i)
        if not html.startswith(delimiter, end):
            raise ValueError('Unrecognized v0.1 browser asset format')
        i = end + len(delimiter)
    return result

def load_assets(project):
    missing = [n for n in (*REQUIRED, BROWSER) if not (project/n).is_file()]
    if missing:
        raise ValueError(f'Project data missing in {project}: {", ".join(missing)}. '
                         'Run ./run.sh --import-project /path/to/frame_studio_v0.1.zip first.')
    result = json.loads((project/BROWSER).read_text())
    metadata = json.loads((project/'scene/camera_metadata.json').read_text())
    if (result['metadata'] != metadata or set(result['assets']) != set(BASES)
            or set(result['mesh']) != {'room', 'open', 'closed'}):
        raise ValueError('Browser camera/mesh assets do not match the V2.4 project')
    for base in BASES:
        if not (project/f'prompts/prompt_{base}.txt').read_text().strip():
            raise ValueError(f'Empty prompt for {base}')
        for suffix in ('', '_api'):
            json.loads((project/f'workflows/qwen21_spa_v24_{base}{suffix}.json').read_text())
    return result

def import_project(source, data):
    """Import only known project resources, never old Python or HTML code."""
    source, data = Path(source).expanduser(), Path(data)
    data.mkdir(parents=True, exist_ok=True)
    target = data/'project'
    if source.is_dir():
        if not (source/REQUIRED[0]).is_file() and (source/'frame_studio'/REQUIRED[0]).is_file():
            source = source/'frame_studio'
        def read(name):
            p = source/name
            if not p.is_file():
                raise FileNotFoundError(name)
            if p.stat().st_size > MAX_FILE_SIZE:
                raise ValueError(f'Project file too large: {name}')
            return p.read_bytes()
        return _import(read, target, data)
    with zipfile.ZipFile(source) as archive:
        names = archive.namelist()
        candidates = [n[:-len(REQUIRED[0])] for n in names
                      if n == REQUIRED[0] or n.endswith('/'+REQUIRED[0])]
        if len(candidates) != 1:
            raise ValueError('ZIP must contain exactly one V2.4 scene')
        prefix = candidates[0]
        # No extraction APIs: only explicit known paths are copied.
        def read(name):
            full = prefix + name
            if names.count(full) != 1:
                if full not in names:
                    raise FileNotFoundError(name)
                raise ValueError(f'Duplicate ZIP member: {full}')
            info = archive.getinfo(full)
            if info.is_dir() or info.file_size > MAX_FILE_SIZE:
                raise ValueError(f'Invalid project file: {name}')
            return archive.read(info)
        return _import(read, target, data)

def _import(read, target, data):
    with tempfile.TemporaryDirectory(prefix='.project-import-', dir=data) as tmp:
        stage = Path(tmp)/'project'
        stage.mkdir()
        for name in (*REQUIRED, *OPTIONAL):
            try:
                content = read(name)
            except FileNotFoundError:
                if name in OPTIONAL:
                    continue
                raise
            dst = stage/name
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(content)
        try:
            browser = json.loads(read(BROWSER))
        except FileNotFoundError:
            browser = extract_browser_assets(read('static/index.html').decode('utf-8'))
        (stage/BROWSER).write_text(json.dumps(browser, separators=(',', ':')))
        load_assets(stage)
        if target.exists():
            if all((target/n).is_file() and (target/n).read_bytes() == (stage/n).read_bytes()
                   for n in (*REQUIRED, BROWSER)):
                return target
            raise ValueError(f'{target} already exists with different contents; use a new --data directory.')
        stage.rename(target)
    return target
