import { z } from "zod";
import { Id } from "./common.js";

// Films and covers a platform wants as bytes (PRD FR-PO-6, ADR-M20). The Studio
// passes no media (TC-6): the worker sends them, with no token of an account.

/**
 * `POST /api/worker/uploads/claim`. Beside the job queue on purpose: a Studio
 * from before would not know the kind of job, and an upload must not wait for a
 * render.
 */
export const UploadClaim = z.object({
  id: Id,
  /** A link that expires. */
  from: z.url(),
  bytes: z.number().int().positive(),
  mime: z.string(),
  /** Whoever has this address can send the file: a secret, never logged. */
  to: z.url(),
});
export type UploadClaim = z.infer<typeof UploadClaim>;

/** `POST /api/worker/uploads/:id`. A 409 answers: stop, nobody wants it any more. */
export const UploadNews = z.strictObject({
  state: z.enum(["sending", "sent", "failed"]),
});
export type UploadNews = z.infer<typeof UploadNews>;

/** Without news for this long, another worker may take it. */
export const UPLOAD_LEASE_MS = 2 * 60_000;
