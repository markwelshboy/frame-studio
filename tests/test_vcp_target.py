import contextlib
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from dataclasses import FrozenInstanceError

import app
import engine
import vcp_target as V


class VcpChecks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.path = self.root/'config.json'
        self.config = {
            'active_target': 'first',
            'targets': {
                'first': {'ssh': ['root@192.0.2.10', '-p', '24605', '-i', '/tmp/test key'],
                          'pod_id': 'pod-first', 'provider': 'runpod'},
                'second': {'ssh': ['-p32805', 'root@192.0.2.20'], 'pod_id': 'pod-second'},
            }
        }
        self.save()
        env = patch.dict(os.environ, {'VCP_CONFIG': str(self.path)}, clear=True)
        env.start()
        self.addCleanup(env.stop)

    def save(self):
        self.path.write_text(json.dumps(self.config))

    def test_snapshot_survives_target_changes(self):
        args = app.parse(['--vcp-target'])
        pinned = args.vcp_snapshot
        expected = ('-p', '24605', '-i', '/tmp/test key', 'root@192.0.2.10')
        self.assertEqual(args.ssh_args, expected)
        self.assertEqual(pinned.endpoint, 'root@192.0.2.10:24605')
        self.assertEqual(args.device, 'OPTIX')
        self.assertIn('first', app.backend_label(args))
        self.assertNotIn('test key', json.dumps(pinned.public()))
        self.config['active_target'] = 'second'
        self.config['targets']['first']['ssh'] = ['root@192.0.2.99']
        self.save()
        self.assertEqual(app.parse(['--vcp-target', 'active']).vcp_snapshot.name, 'second')
        self.assertEqual(app.parse(['--vcp-target', 'first']).ssh_args, ('root@192.0.2.99',))
        self.path.unlink()
        self.assertEqual(args.ssh_args, expected)
        self.assertEqual(pinned.pod_id, 'pod-first')
        with self.assertRaises(FrozenInstanceError):
            pinned.name = 'second'

        # A render uses the captured argv, even after the source config is gone.
        scene = self.root/'scene.blend'
        scene.write_bytes(b'test')
        out = self.root/'output'
        out.mkdir()
        with patch.object(engine.subprocess, 'run', side_effect=RuntimeError('stop after SSH invocation')) as run:
            with self.assertRaisesRegex(RuntimeError, 'stop after'):
                engine.render({'scene_file': str(scene)}, out, args)
        command = run.call_args.args[0]
        self.assertEqual(tuple(command[5:-1]), expected)
        self.assertIn('/opt/blender/blender', command[-1])

    def test_named_and_existing_modes(self):
        args = app.parse(['--vcp-target', 'second', '--device', 'CUDA'])
        self.assertEqual(args.vcp_snapshot.endpoint, 'root@192.0.2.20:32805')
        self.assertEqual(args.device, 'CUDA')
        self.assertEqual(app.parse(['--ssh-target', 'spa-pod']).ssh_args, ('spa-pod',))
        self.assertEqual(app.parse([]).device, 'CPU')
        with patch.dict(os.environ, {'FRAME_STUDIO_VCP_TARGET': 'active'}):
            self.assertEqual(app.parse([]).vcp_snapshot.name, 'first')
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                app.parse(['--ssh-target', 'spa-pod'])

    def test_invalid_config_no_fallback(self):
        self.assertRaises(ValueError, V.snapshot, 'missing')
        self.config.pop('active_target')
        self.config['ssh'] = ['root@192.0.2.99']
        self.save()
        self.assertRaises(ValueError, V.snapshot)
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            app.parse(['--vcp-target'])
        for bad in ([], 'ssh root@host', ['-p'], ['root@host', 'command'],
                    ['--', '-bad'], ['-p', '22']):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                V.normalize_ssh(bad)

    def test_submission_resume_target_check(self):
        args = app.parse(['--vcp-target'])
        studio = app.Studio.__new__(app.Studio)
        studio.args = args
        submitted = {'submitted_vcp_target': args.vcp_snapshot.public()}
        studio.check_submission_target(submitted)
        self.config['active_target'] = 'second'
        self.save()
        studio.args = app.parse(['--vcp-target'])
        with self.assertRaisesRegex(RuntimeError, 'Prompt belongs to VCP target first'):
            studio.check_submission_target(submitted)
        studio.check_submission_target({})  # legacy prompt ID
