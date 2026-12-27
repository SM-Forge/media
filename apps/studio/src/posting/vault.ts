import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const CIPHER = "aes-256-gcm";
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Seals secrets before they are stored (FR-PO-2, ADR-M20). A sealed value is
 * `<key version>.<nonce>.<text and tag>`. It opens only for the place it was
 * sealed for: copied to another row, it is worth nothing.
 */
export class Vault {
  // Private for real, so that no log or inspection of the object shows a key.
  readonly #keys: ReadonlyMap<string, Buffer>;
  readonly #newest: string;

  /**
   * `1:<32 bytes in base64>`. To change the key, put the new one in front, with
   * the next number, and keep the old one: `2:<new>,1:<old>`.
   */
  constructor(setting: string) {
    const keys = setting.split(",").map((part) => {
      const [, version, text] = /^\s*([1-9]\d*):(\S+)\s*$/.exec(part) ?? [];
      const key = Buffer.from(text ?? "", "base64");
      if (!version || key.length !== KEY_BYTES)
        throw new Error(
          "POSTING_TOKEN_KEY must be <version>:<32 bytes in base64>",
        );
      return [version, key] as const;
    });
    this.#keys = new Map(keys);
    if (this.#keys.size !== keys.length)
      throw new Error("POSTING_TOKEN_KEY has a version twice");
    this.#newest = keys[0]![0];
  }

  seal(secret: string, place: string): string {
    const version = this.#newest;
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(CIPHER, this.#keys.get(version)!, nonce, {
      authTagLength: TAG_BYTES,
    }).setAAD(Buffer.from(`${version}|${place}`));
    const sealed = Buffer.concat([
      cipher.update(secret, "utf8"),
      cipher.final(),
      cipher.getAuthTag(),
    ]);
    return [
      version,
      nonce.toString("base64url"),
      sealed.toString("base64url"),
    ].join(".");
  }

  open(value: string, place: string): string {
    try {
      const [version, nonce, sealed] = value.split(".");
      const bytes = Buffer.from(sealed!, "base64url");
      const decipher = createDecipheriv(
        CIPHER,
        this.#keys.get(version!)!,
        Buffer.from(nonce!, "base64url"),
        { authTagLength: TAG_BYTES },
      )
        .setAAD(Buffer.from(`${version}|${place}`))
        .setAuthTag(bytes.subarray(-TAG_BYTES));
      return (
        decipher.update(bytes.subarray(0, -TAG_BYTES), undefined, "utf8") +
        decipher.final("utf8")
      );
    } catch {
      // Without the cause: nothing of the value may reach a log.
      throw new SealError();
    }
  }
}

/** The key is another one, or the value was changed or moved: a new sign-in helps. */
export class SealError extends Error {
  constructor() {
    super("a stored secret cannot be read with this key");
    this.name = "SealError";
  }
}
