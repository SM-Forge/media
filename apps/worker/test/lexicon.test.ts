import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { VOICE_PROJECT } from "../src/index.js";

// V1-29b: tech words as developers say them. The owner heard "git",
// "commit" and "checkout" mispronounced (#42); Kokoro's French read *git* as
// "jee" and *commit* like "commis". `voice/lexicon.json` holds the phonemes.

const LEXICON = JSON.parse(
  readFileSync(new URL("../voice/lexicon.json", import.meta.url), "utf8"),
) as Record<"en" | "fr", Record<string, string>>;

describe("the pronunciation lexicon (V1-29b)", () => {
  test("covers the words the owner heard wrong, in both languages", () => {
    for (const word of ["git", "commit", "checkout"])
      expect(LEXICON.fr).toHaveProperty(word);
    for (const word of ["README", "JSON", "YAML", "Node.js"])
      expect(LEXICON.en).toHaveProperty(word);
  });
  test("one entry per word, whatever its case; every entry has phonemes", () => {
    for (const entries of [LEXICON.en, LEXICON.fr]) {
      const keys = Object.keys(entries).map((k) => k.toLowerCase());
      expect(new Set(keys).size).toBe(keys.length);
      for (const [word, phonemes] of Object.entries(entries)) {
        expect(word.trim()).toBe(word);
        expect(phonemes.trim().length, word).toBeGreaterThan(0);
        expect(phonemes, word).not.toMatch(/[/[\]()]/);
      }
    }
  });
});

const has = (command: string) => {
  try {
    execFileSync("which", [command], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const VOICE = has("uv") && existsSync(`${VOICE_PROJECT}/.venv`);

/** The phonemes Kokoro would speak for each text (no model is loaded). */
function phonemes(lang: "a" | "f", texts: string[]) {
  const out = execFileSync(
    "uv",
    [
      ...["run", "--frozen", "--no-build", "--quiet"],
      ...["--project", VOICE_PROJECT, "python"],
      `${VOICE_PROJECT}phonemes.py`,
      lang,
      ...texts,
    ],
    { encoding: "utf8", timeout: 120_000 },
  );
  return out
    .trim()
    .split("\n")
    .map(
      (l) =>
        JSON.parse(l) as { text: string; phonemes: string; unknown: string[] },
    );
}

describe.runIf(VOICE)("the lexicon in Kokoro's phonemes (V1-29b)", () => {
  test.each([
    { lang: "a", name: "en", frame: (w: string) => `Open ${w} now.` },
    { lang: "f", name: "fr", frame: (w: string) => `Ouvre ${w} maintenant.` },
  ] as const)(
    "$name: each word comes out as listed, in symbols Kokoro knows",
    ({ lang, name, frame }) => {
      const entries = Object.entries(LEXICON[name]);
      const results = phonemes(
        lang,
        entries.map(([w]) => frame(w)),
      );
      results.forEach((r, i) => {
        const [word, expected] = entries[i]!;
        expect(r.phonemes, word).toContain(expected);
        expect(r.unknown, word).toEqual([]);
      });
    },
    120_000,
  );

  test("any case of a word matches, an acronym only as written; the text around is unchanged", () => {
    const [shout, lower, plain] = phonemes("f", [
      "Commente GIT.",
      "Le fichier json.",
      "Le fichier est prêt.",
    ]);
    expect(shout!.phonemes).toContain(LEXICON.fr.git);
    // JSON is an acronym entry: lowercase "json" keeps espeak's reading.
    expect(lower!.phonemes).not.toContain(LEXICON.fr.JSON);
    expect(plain!.phonemes).not.toContain("ʤ");
    const [es] = phonemes("a", ["Yes, the ES modules."]);
    expect(es!.phonemes).toContain(LEXICON.en.ES);
    expect(es!.phonemes.split(LEXICON.en.ES!)).toHaveLength(2);
  }, 120_000);
});
