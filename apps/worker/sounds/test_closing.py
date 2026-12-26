"""V12-56, FR-SD-3: the closing sound rises and falls inside its cut file."""

import unittest

import numpy as np

from sounds import RATE, closing_envelope


class ClosingEnvelopeTest(unittest.TestCase):
    def test_a_smooth_swell_across_the_breath(self):
        peak = int(RATE * 1.25)
        gain = closing_envelope(int(RATE * 2.9), peak)

        self.assertEqual(len(gain), int(RATE * 2.9))
        self.assertEqual(gain[0], 0)
        self.assertEqual(gain[-1], 0)
        self.assertEqual(gain[peak], 1)
        self.assertLess(float(np.max(np.abs(np.diff(gain)))), 0.0001)
        self.assertTrue(np.all(np.diff(gain[:peak]) >= 0))
        self.assertTrue(np.all(np.diff(gain[peak:]) <= 0))
