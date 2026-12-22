import { expect, test } from "vitest";
import {
  isLanguage,
  LANGUAGES,
  STORYBOARD_SCHEMA_VERSION,
} from "../src/index.js";

test("storyboard schema version is 1", () => {
  expect(STORYBOARD_SCHEMA_VERSION).toBe(1);
});

test("a channel language is en or fr (PRD FR-CH-1)", () => {
  expect(LANGUAGES).toEqual(["en", "fr"]);
  expect(isLanguage("fr")).toBe(true);
  expect(isLanguage("de")).toBe(false);
});
