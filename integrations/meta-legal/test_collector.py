import pathlib, tempfile, unittest
from unittest.mock import patch
import subprocess
import collector as c

class CollectorTest(unittest.TestCase):
    def test_explicit_aliases(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d); extra=root/'extra'; extra.write_text('Host TEST_ALIAS\n')
            cfg=root/'config'; cfg.write_text(f'Host node-a Node-B * !excluded\nInclude {extra}\n')
            self.assertEqual(c.aliases(cfg), {'node-a','node-b','test_alias'})
    def test_probe(self):
        output='STACK:4\n"DollyLocalizationConfig",[],{"country":"US"\nHTTP:200\nSTACK:6\nHTTP:000\n'
        with patch('collector.subprocess.run',return_value=subprocess.CompletedProcess([],0,output,'')) as run:
            self.assertEqual(c.probe('node-a'),{'4':{'status':'ok','region':'US'},'6':{'status':'unknown','http':'000'}})
            self.assertIn('StrictHostKeyChecking=yes',run.call_args.args[0])
    def test_unconfigured(self):
        with patch('collector.subprocess.run') as run:
            self.assertEqual(c.probe(None)['4']['status'],'ssh_error')
            run.assert_not_called()

if __name__=='__main__': unittest.main()
