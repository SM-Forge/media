import { expect, test } from "vitest";
import { downloadName } from "../../src/web/publish-pack.js";

test("download names are the title in ASCII letters, digits and dashes", () => {
  expect(downloadName("Git aliases", "final.mp4")).toBe(
    "git-aliases-final.mp4",
  );
  expect(downloadName("  Écrire du Git — vite !", "publish-pack.zip")).toBe(
    "ecrire-du-git-vite-publish-pack.zip",
  );
  expect(downloadName("日本語", "final.mp4")).toBe("video-final.mp4");
  expect(downloadName("a".repeat(80), "x.zip")).toBe(`${"a".repeat(60)}-x.zip`);
});
