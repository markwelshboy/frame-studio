import json
from pathlib import Path
import tempfile
import unittest
import zipfile
import project_data as P
from fixtures import create_project

class ImportChecks(unittest.TestCase):
    def test_legacy_zip(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            source=create_project(root/'legacy')
            data=root/'data'
            browser=json.loads((source/P.BROWSER).read_text())
            (source/P.BROWSER).unlink()
            html='const ASSETS='+json.dumps(browser['assets'])+',MESH='+json.dumps(browser['mesh'])+',META='+json.dumps(browser['metadata'])+';'
            (source/'static').mkdir()
            (source/'static/index.html').write_text(html)
            (source/'app.py').write_text('do not import me')
            bundle=root/'legacy.zip'
            with zipfile.ZipFile(bundle,'w') as z:
                for p in source.rglob('*'):
                    if p.is_file():
                        z.write(p,'frame_studio/'+str(p.relative_to(source)))
                z.writestr('../unsafe.txt','do not extract')
            data.mkdir()
            (data/'state.json').write_text('preserved')
            installed=P.import_project(bundle,data)
            self.assertEqual(P.load_assets(installed),browser)
            self.assertEqual((data/'state.json').read_text(),'preserved')
            self.assertFalse((installed/'app.py').exists())
            self.assertFalse((root/'unsafe.txt').exists())
            self.assertEqual(P.import_project(bundle,data),installed)
            (installed/'prompts/prompt_A_front.txt').write_text('locally edited')
            with self.assertRaisesRegex(ValueError,'already exists'):
                P.import_project(bundle,data)
            self.assertEqual((installed/'prompts/prompt_A_front.txt').read_text(),'locally edited')

    def test_source_directory(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d)
            source=create_project(root/'legacy')
            installed=P.import_project(source,root/'data')
            self.assertEqual(P.load_assets(installed),P.load_assets(source))

    def test_missing_project(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(ValueError,'--import-project'):
                P.load_assets(Path(d))
