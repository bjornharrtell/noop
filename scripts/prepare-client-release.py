#!/usr/bin/env python3
"""Set a client's release metadata before bundling, including its update channel."""
import argparse
import json
from pathlib import Path
import re

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--app', type=Path, default=Path('src/state'), help='the directory of version.ts')
parser.add_argument('--config', type=Path, default=Path('nsh.json'))
parser.add_argument('--version', required=True)
parser.add_argument('--build', type=int, required=True)
parser.add_argument('--channel', choices=['direct', 'store'], default='direct')
args = parser.parse_args()
if not re.fullmatch(r'\d+\.\d+\.\d+', args.version) or args.build < 3:
    parser.error('use a stable semantic version and a build greater than the existing Store build 2')
path = args.config
config = json.loads(path.read_text())
config.update(id='dev.noop.app', version=args.version, build=args.build)
config['updater'].pop('github', None)
config['updater']['url'] = 'https://noop.allsum.io/api/updates/direct/latest.json'
if args.channel == 'store':
    config['id'] = 'dev.huacnlee.noop'
    config['updater']['url'] = 'https://github.com/huacnlee/noop/releases/latest/download/store-latest.json'
    # The Mac App Store takes only sandboxed apps; the direct download stays unsandboxed.
    config.setdefault('macos', {})['entitlements'] = {
        **config['macos'].get('entitlements', {}),
        'com.apple.security.app-sandbox': True,
        'com.apple.security.network.client': True,
        'com.apple.security.device.audio-input': True,
        'com.apple.security.files.user-selected.read-only': True,
    }
path.write_text(json.dumps(config, indent=2) + '\n')
(args.app / 'version.ts').write_text(f'export const CLIENT_VERSION = "{args.version}";\n')
