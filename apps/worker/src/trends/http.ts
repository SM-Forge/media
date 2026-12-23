/** The `fetch` the trend sources use; tests pass a recorded one. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** One source request never takes longer, nor reads more. */
export const SOURCE_TIMEOUT_MS = 15_000;
export const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

/** A generic client name: no account, address or machine detail (public sources only). */
export const USER_AGENT =
  "media-studio-trends/1.0 (+https://github.com/SM-Forge/media)";

/** A source request that failed; its message never holds the URL (a query may carry an API key). */
export class SourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceError";
  }
}

/**
 * GETs a public https URL and returns its body as text, at most
 * MAX_SOURCE_BYTES, within SOURCE_TIMEOUT_MS. No cookies, no credentials;
 * redirects are followed by `fetch` itself.
 */
export async function getText(
  fetchImpl: Fetch,
  url: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<string> {
  if (!url.startsWith("https://"))
    throw new SourceError("only https:// sources are fetched");
  const timeout = AbortSignal.timeout(SOURCE_TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      headers: { "user-agent": USER_AGENT, ...headers },
      credentials: "omit",
      redirect: "follow",
      signal: combined,
    });
  } catch (error) {
    throw new SourceError(
      timeout.aborted
        ? `no answer within ${SOURCE_TIMEOUT_MS / 1000} s`
        : `request failed (${(error as Error).name})`,
    );
  }
  if (!response.ok) throw new SourceError(`HTTP ${response.status}`);
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_SOURCE_BYTES)
    throw new SourceError("the answer is too large");
  return readCapped(response);
}

export async function getJson(
  fetchImpl: Fetch,
  url: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<unknown> {
  const text = await getText(
    fetchImpl,
    url,
    { accept: "application/json", ...headers },
    signal,
  );
  try {
    return JSON.parse(text);
  } catch {
    throw new SourceError("the answer is not JSON");
  }
}

async function readCapped(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_SOURCE_BYTES) {
      await reader.cancel();
      throw new SourceError("the answer is too large");
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
