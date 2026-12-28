import type { StepFailure } from "@media/schema";

/** A request that is well-formed HTTP but cannot be accepted as is (HTTP 422). */
export class RejectedError extends Error {
  constructor(
    message: string,
    readonly issues?: unknown,
  ) {
    super(message);
    this.name = "RejectedError";
  }
}

/** The thing named in the path does not exist (HTTP 404). */
export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

/** The request clashes with the current state, e.g. a slug already taken (HTTP 409). */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

/** For a page from before an update: it does not say what the owner saw there. */
export const LOAD_AGAIN =
  "This page is older than the Studio. Load the page again, then try it once more.";

/** What a step or a scan records when the owner cancels it (FR-PL-10). */
export const CANCELLED: StepFailure = {
  reason: "cancelled",
  detail: "cancelled by the owner",
};

/** The `code` of an error or of one of its causes (Postgres SQLSTATE, zlib). */
export function errorCode(error: unknown): string | undefined {
  for (let e = error; e && typeof e === "object"; e = (e as Error).cause) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string") return code;
  }
  return undefined;
}

/** What went wrong, for the log: a database error's own text holds the values of its query. */
export const reasonOf = (error: unknown): string =>
  error instanceof RejectedError
    ? error.message
    : (errorCode(error) ?? (error as Error).name);
