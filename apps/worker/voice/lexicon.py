"""Tech words as developers say them (V1-29b): the pronunciation lexicon.

`lexicon.json` maps words to Kokoro phonemes per language. English goes
through misaki, which reads inline pronunciations: `[word](/phonemes/)`.
French goes through espeak, which does not, so `LexiconG2P` phonemizes the
text around each lexicon word and puts the word's phonemes in itself.
"""

import json
import os
import re
from typing import Callable, Dict, Optional, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
LANGUAGES = {"a": "en", "b": "en", "f": "fr"}


def load(lang_code: str) -> Dict[str, str]:
    """The lexicon of a Kokoro language code; empty for a language with none."""
    with open(os.path.join(HERE, "lexicon.json"), encoding="utf-8") as f:
        data = json.load(f)
    return data.get(LANGUAGES.get(lang_code, ""), {})


def pattern(entries: Dict[str, str]) -> Optional["re.Pattern[str]"]:
    """One regex for every entry, longest first. A key with two or more
    capitals (JSON) matches only as written; any other key in any case."""
    if not entries:
        return None
    parts = []
    for key in sorted(entries, key=len, reverse=True):
        body = re.escape(key).replace(r"\ ", r"\s+")
        acronym = sum(c.isupper() for c in key) >= 2
        parts.append(body if acronym else f"(?i:{body})")
    return re.compile(r"(?<![\w.\-])(" + "|".join(parts) + r")(?![\w\-])")


def lookup(entries: Dict[str, str], word: str) -> str:
    """The phonemes of a matched word, whatever its case."""
    if word in entries:
        return entries[word]
    folded = " ".join(word.split()).lower()
    for key, phonemes in entries.items():
        if key.lower() == folded:
            return phonemes
    raise KeyError(word)


def mark_en(text: str, entries: Dict[str, str]) -> str:
    """English: each lexicon word becomes misaki's `[word](/phonemes/)`."""
    rx = pattern(entries)
    if rx is None:
        return text
    return rx.sub(lambda m: f"[{m.group(1)}](/{lookup(entries, m.group(1))}/)", text)


class LexiconG2P:
    """French: espeak for the text, the lexicon's phonemes for its words."""

    def __init__(self, inner: Callable[[str], Tuple[str, None]], entries: Dict[str, str]):
        self.inner = inner
        self.entries = entries
        self.rx = pattern(entries)

    def __call__(self, text: str) -> Tuple[str, None]:
        if self.rx is None:
            return self.inner(text)
        pieces = []
        last = 0
        for m in self.rx.finditer(text):
            pieces.append(self._espeak(text[last : m.start()]))
            pieces.append(lookup(self.entries, m.group(1)))
            last = m.end()
        pieces.append(self._espeak(text[last:]))
        return " ".join(p for p in pieces if p), None

    def _espeak(self, segment: str) -> str:
        if not segment.strip():
            return ""
        ps, _ = self.inner(segment)
        return (ps or "").strip()


def apply(pipe, lang_code: str, text: str) -> str:
    """Sets the lexicon on a Kokoro pipeline; returns the text to speak."""
    entries = load(lang_code)
    if LANGUAGES.get(lang_code) == "en":
        return mark_en(text, entries)
    if entries:
        pipe.g2p = LexiconG2P(pipe.g2p, entries)
    return text
