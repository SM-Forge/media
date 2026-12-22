import { expect, test } from "vitest";
import { parseSceneRef, sceneRef } from "../src/index.js";

test("builds and parses key@version", () => {
  expect(sceneRef("title-card", 2)).toBe("title-card@2");
  expect(parseSceneRef("title-card@2")).toEqual({
    key: "title-card",
    version: 2,
  });
});

test("rejects bad keys, versions and references", () => {
  expect(() => sceneRef("Title", 1)).toThrow(/key/);
  expect(() => sceneRef("title", 0)).toThrow(/version/);
  expect(() => parseSceneRef("title@0")).toThrow(/reference/);
});
