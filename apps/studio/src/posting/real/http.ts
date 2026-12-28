import type { PostingPlatform } from "@media/schema";
import type { z } from "zod";
import { PlatformError } from "../platform.js";

// What the three real platforms share (V13-9, ADR-M23): one request, and
// nothing of it in an error. An address, a header or an answer can hold a secret.

export type Fetch = typeof fetch;

export interface Answer {
  status: number;
  headers: Headers;
  /** Null: no JSON. */
  body: unknown;
}

export interface Request {
  method?: "GET" | "POST" | "PUT" | "DELETE";
  url: URL | string;
  headers?: Record<string, string>;
  body?: string | URLSearchParams;
  signal?: AbortSignal | undefined;
}

/** One request. Whatever goes wrong on the way is "no answer": it may have been done. */
export async function request(
  fetchImpl: Fetch,
  platform: PostingPlatform,
  { url, method = "GET", headers, body, signal }: Request,
): Promise<Answer> {
  let status: number;
  let answered: Headers;
  let text: string;
  try {
    const response = await fetchImpl(url, {
      method,
      ...(headers && { headers }),
      ...(body !== undefined && { body }),
      ...(signal && { signal }),
      // Another address would get the access too.
      redirect: "manual",
    });
    ({ status, headers: answered } = response);
    text = await response.text();
  } catch {
    // Without the cause: it can name the address.
    throw new PlatformError(platform, "no_answer");
  }
  try {
    return { status, headers: answered, body: JSON.parse(text) as unknown };
  } catch {
    return { status, headers: answered, body: null };
  }
}

export const isOk = ({ status }: Answer): boolean =>
  status >= 200 && status < 300;

/** The part of an answer that is used; new fields are no matter. An odd one says nothing. */
export function read<T extends z.ZodType>(
  platform: PostingPlatform,
  schema: T,
  body: unknown,
): z.infer<T> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new PlatformError(platform, "no_answer");
  return parsed.data;
}

/** `Retry-After` in seconds, else the given wait. */
export function retryAt(answer: Answer, now: number, waitMs: number): Date {
  const seconds = Number(answer.headers.get("retry-after") ?? "");
  return new Date(now + (seconds > 0 ? seconds * 1000 : waitMs));
}

/** A whole number a platform counted; null: it did not say. */
export const counted = (value: unknown): number | null => {
  const n = typeof value === "string" && value !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n >= 0
    ? Math.round(n)
    : null;
};
