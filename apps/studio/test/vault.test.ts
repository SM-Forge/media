import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { describe, expect, test } from "vitest";
import { SealError, Vault } from "../src/posting/vault.js";

// V13-1 (PRD FR-PO-2): secrets are sealed before they are stored.

const key = () => randomBytes(32).toString("base64");
const secret = "the access of an account é";

describe("the vault", () => {
  test("opens what it sealed, and seals the same text differently each time", () => {
    const vault = new Vault(`1:${key()}`);
    const [a, b] = [vault.seal(secret, "row/1"), vault.seal(secret, "row/1")];
    expect(a).not.toBe(b);
    expect(a).not.toContain(secret);
    expect(vault.open(a, "row/1")).toBe(secret);
    expect(vault.open(b, "row/1")).toBe(secret);
    expect(vault.open(vault.seal("", "row/1"), "row/1")).toBe("");
  });

  test("a value that was moved, changed or cut opens nowhere, and the error shows nothing", () => {
    const vault = new Vault(`1:${key()}`);
    const sealed = vault.seal(secret, "row/1");
    const [version, nonce, text] = sealed.split(".") as [
      string,
      string,
      string,
    ];
    const flipped = (text.startsWith("A") ? "B" : "A") + text.slice(1);
    for (const [value, place] of [
      [sealed, "row/2"],
      [`${version}.${nonce}.${flipped}`, "row/1"],
      [`${version}.${nonce}.${text.slice(0, 8)}`, "row/1"],
      [`2.${nonce}.${text}`, "row/1"],
      ["", "row/1"],
    ] as const) {
      expect(() => vault.open(value, place)).toThrow(SealError);
      try {
        vault.open(value, place);
      } catch (error) {
        expect(inspect(error)).not.toContain(text);
        expect((error as Error).cause).toBeUndefined();
      }
    }
    expect(() => new Vault(`1:${key()}`).open(sealed, "row/1")).toThrow(
      SealError,
    );
  });

  test("a new key seals, and the old one still opens", () => {
    const [old, fresh] = [key(), key()];
    const sealed = new Vault(`1:${old}`).seal(secret, "row/1");
    const both = new Vault(`2:${fresh},1:${old}`);
    expect(both.open(sealed, "row/1")).toBe(secret);
    const again = both.seal(secret, "row/1");
    expect(again).toMatch(/^2\./);
    expect(new Vault(`2:${fresh}`).open(again, "row/1")).toBe(secret);
  });

  test("a wrong setting is refused without showing it, and a vault shows no key", () => {
    const good = key();
    for (const setting of [good, `1:${good.slice(4)}`, `0:${good}`, "1:"]) {
      expect(() => new Vault(setting)).toThrow(/^POSTING_TOKEN_KEY must be/);
      try {
        new Vault(setting);
      } catch (error) {
        expect((error as Error).message).not.toContain(good.slice(4));
      }
    }
    expect(() => new Vault(`1:${good},1:${key()}`)).toThrow(/twice/);
    const vault = new Vault(`1:${good}`);
    expect(inspect(vault, { depth: 9 })).not.toMatch(/Buffer|Map/);
    expect(JSON.stringify(vault)).toBe("{}");
  });
});
