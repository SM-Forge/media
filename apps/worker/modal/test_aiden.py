"""ADR-M31. Exercise the admission check without a Modal installation or GPU."""
import sys
import unittest
from unittest.mock import MagicMock, patch

with patch.dict(sys.modules, {"modal": MagicMock()}):
    from aiden import valid


class RequestTest(unittest.TestCase):
    def test_only_text_and_direction(self):
        line = dict(line=0, text="Hello.", direction="Calm.")
        job = dict(lines=[line], voice="aiden", first=8, takes=4, seed=9999)
        self.assertTrue(valid(job))
        # A script may say "data:".
        self.assertTrue(valid(job | dict(lines=[line | dict(text="Here is the data: nine out of ten.")])))
        for extra in (dict(audio="sample"), dict(sampleAssetIds=[]), dict(embedding=[1]),
                      dict(voice="clone"), dict(seed=True), dict(first=9), dict(takes=5),
                      dict(lines=[]), dict(lines=[line, line]), dict(lines=[None])):
            self.assertFalse(valid(job | extra))
        for extra in (dict(audio="sample"), dict(text=[1]), dict(text="data:audio/wav;base64,AAAA"),
                      dict(direction={"audio": "sample"}), dict(line=-1), dict(text="x " * 301)):
            self.assertFalse(valid(job | dict(lines=[line | extra])))


if __name__ == "__main__":
    unittest.main()
