import importlib.util
from pathlib import Path
from types import SimpleNamespace as Turn
import unittest

spec=importlib.util.spec_from_file_location('speaker',Path(__file__).resolve().parents[1]/'scripts/speaker-ambient.py')
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

class SpeakerTurnsTests(unittest.TestCase):
    def test_changes_keep_boundaries_and_uncovered_voice(self):
        raw=[Turn(start=0,end=2,speaker=0),Turn(start=2,end=4,speaker=1)]
        result=m.speech_turns(raw,[dict(start=0,end=96000)],6)
        self.assertEqual([(x['start'],x['end'],x['speaker']) for x in result],[(0,2,0),(2,4,1),(4,6,None)])

    def test_overlap_is_unknown_and_keeps_all_audio(self):
        raw=[Turn(start=0,end=3,speaker=0),Turn(start=1,end=4,speaker=1)]
        result=m.speech_turns(raw,[dict(start=0,end=64000)],4)
        self.assertEqual([(x['start'],x['end'],x['speaker']) for x in result],[(0,1,0),(1,3,None),(3,4,1)])
        self.assertTrue(result[1]['uncertain'])
        self.assertEqual(sum(x['end']-x['start'] for x in result),4)

    def test_tiny_boundary_does_not_become_tiny_asr_request(self):
        result=m.speech_turns([Turn(start=.03,end=4.8,speaker=0)],[dict(start=0,end=80000)],5)
        self.assertEqual(len(result),1)
        self.assertEqual((result[0]['start'],result[0]['end']),(0,5))

    def test_prior_voice_across_silence_does_not_prevent_boundary_attachment(self):
        raw=[Turn(start=0,end=2,speaker=0),Turn(start=3.4,end=6,speaker=1)]
        result=m.speech_turns(raw,[dict(start=0,end=32000),dict(start=48000,end=96000)],6)
        self.assertEqual(len(result),2)
        self.assertEqual((result[1]['start'],result[1]['end'],result[1]['speaker']),(3,6,1))

if __name__=='__main__':unittest.main()
