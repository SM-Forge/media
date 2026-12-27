// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createApi } from "../../src/web/api.js";
import { newSeed } from "../../src/web/channel-form.js";
import { copyText } from "../../src/web/copy.js";

// Over plain http (the Studio on a phone, V12-89) a browser has no
// `navigator.clipboard`, `crypto.subtle` or `crypto.randomUUID`.
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "clipboard");
  Reflect.deleteProperty(document, "execCommand");
});

const clipboard = (value: unknown) =>
  Object.defineProperty(navigator, "clipboard", { configurable: true, value });

test("with a clipboard, the text goes there, and a refusal is told", async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined);
  clipboard({ writeText });
  expect(await copyText("a caption")).toBe(true);
  expect(writeText).toHaveBeenCalledWith("a caption");
  writeText.mockRejectedValueOnce(new Error("not allowed"));
  expect(await copyText("a caption")).toBe(false);
});

test("without one, the text is selected and copied, and the focus goes back", async () => {
  clipboard(undefined);
  const button = document.body.appendChild(document.createElement("button"));
  button.focus();
  let selected = "";
  Object.defineProperty(document, "execCommand", {
    configurable: true,
    value: (command: string) => {
      const field = document.activeElement as HTMLTextAreaElement;
      selected = field.value.slice(field.selectionStart, field.selectionEnd);
      return command === "copy";
    },
  });
  expect(await copyText("Line 1\n\n#git")).toBe(true);
  expect(selected).toBe("Line 1\n\n#git");
  expect(document.querySelector("textarea")).toBeNull();
  expect(document.activeElement).toBe(button);
});

test("a new look has a seed, and an upload says where it works", async () => {
  vi.stubGlobal("crypto", {
    getRandomValues: (bytes: Uint8Array) => bytes.fill(10),
  });
  expect(newSeed()).toBe("0a0a0a0a");
  const request = vi.fn<typeof fetch>();
  const file = new File(["x"], "logo.png", { type: "image/png" });
  await expect(
    createApi("", request).uploadAsset("brand", file),
  ).rejects.toThrow("Open the Studio on the computer");
  expect(request).not.toHaveBeenCalled();
});
