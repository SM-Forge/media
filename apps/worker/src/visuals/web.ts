import { lookup } from "node:dns/promises";
import { createWriteStream } from "node:fs";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { USER_AGENT } from "../trends/http.js";
import { VisualProblem } from "./problem.js";

// The worker opens addresses that an agent read on the web, so an address may
// be hostile (TRD §10.2, the owner's limits of 2026-12-24): only public ones,
// checked on the very address the connection uses, so that a name cannot
// answer one address to the check and another to the connection.

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  PRIVATE.addSubnet(net, bits, "ipv4");
// Of 2000::/3, the only public part of IPv6: what tunnels to an IPv4 address,
// special uses and documentation.
for (const [net, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
] as const)
  PRIVATE.addSubnet(net, bits, "ipv6");
const PUBLIC_V6 = new BlockList();
PUBLIC_V6.addSubnet("2000::", 3, "ipv6");

/** Whether an IP address is on the public internet. Anything unclear is not. */
export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !PRIVATE.check(ip, "ipv4");
  if (family === 6)
    return PUBLIC_V6.check(ip, "ipv6") && !PRIVATE.check(ip, "ipv6");
  return false;
}

export type Resolve = (
  host: string,
) => Promise<{ address: string; family: number }[]>;
const resolveHost: Resolve = (host) => lookup(host, { all: true });

/**
 * The addresses of a host, all public, or a refusal: a name with one private
 * address among them is refused as a whole.
 */
export async function publicAddresses(
  host: string,
  resolve: Resolve = resolveHost,
): Promise<{ address: string; family: number }[]> {
  // An address instead of a name is never a page someone published.
  if (isIP(host.replace(/^\[|\]$/g, "")))
    throw new VisualProblem("the address is not a public web page");
  let found;
  try {
    found = await resolve(host);
  } catch {
    throw new VisualProblem("the site was not found");
  }
  if (found.length === 0 || !found.every((a) => isPublicAddress(a.address)))
    throw new VisualProblem("the address is not a public web page");
  return found;
}

/** The `lookup` of a connection: what it returns is what the socket connects to. */
export function publicLookup(resolve?: Resolve): LookupFunction {
  return (host, options, done) => {
    publicAddresses(host, resolve).then(
      (all) =>
        options.all
          ? done(null, all)
          : done(null, all[0]!.address, all[0]!.family),
      (error: Error) => done(error, "", 4),
    );
  };
}

/** A web address the worker may open: https, the usual port, no login in it. */
export function webAddress(value: string, base?: URL): URL {
  if (!URL.canParse(value, base))
    throw new VisualProblem("it has no web address");
  const url = new URL(value, base);
  if (url.protocol === "http:" && url.port === "") url.protocol = "https:";
  if (
    url.protocol !== "https:" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== ""
  )
    throw new VisualProblem("the address is not a public web page");
  return url;
}

const MAX_REDIRECTS = 5;
const JSON_BYTES = 4 * 1024 * 1024;
const JSON_TIMEOUT_MS = 20_000;
/** How long to wait before asking a busy source again. */
const PAUSES_MS = [2_000, 6_000];

/** A problem of the moment: the same request may work a little later. */
class BusySource extends VisualProblem {}
/** Whether an error may pass: a busy source, or a connection that broke; never a refusal of ours. */
const passes = (error: unknown) =>
  error instanceof BusySource || !(error instanceof VisualProblem);

export interface WebDeps {
  resolve?: Resolve;
  /** Tests only: no waiting. */
  pausesMs?: readonly number[];
  /** Tests only: talks to a server of their own. */
  request?: (
    url: URL,
    options: RequestOptions,
    answer: (response: IncomingMessage) => void,
  ) => ClientRequest;
}

/** Downloads from public web addresses only, with a limit on time, size and type. */
export class PublicWeb {
  constructor(private readonly deps: WebDeps = {}) {}

  /** The first answer that is not a redirect; each redirect is checked like a new address. */
  private async open(
    address: string,
    accept: string,
    signal: AbortSignal,
  ): Promise<IncomingMessage> {
    let url = webAddress(address);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await this.send(url, accept, signal);
      const status = response.statusCode ?? 0;
      const { location } = response.headers;
      if (status >= 300 && status < 400 && location) {
        response.destroy();
        url = webAddress(location, url);
        continue;
      }
      if (status !== 200) {
        response.destroy();
        if (status === 429 || status >= 500)
          throw new BusySource(`the site refused it (${status})`);
        throw new VisualProblem(
          status === 404 || status === 410
            ? "the page does not exist"
            : `the site refused it (${status})`,
        );
      }
      return response;
    }
    throw new VisualProblem("the site sends it round in circles");
  }

  private async send(
    url: URL,
    accept: string,
    signal: AbortSignal,
  ): Promise<IncomingMessage> {
    // `lookup` is not asked about an address, only about a name.
    if (isIP(url.hostname.replace(/^\[|\]$/g, "")))
      throw new VisualProblem("the address is not a public web page");
    const send = this.deps.request ?? httpsRequest;
    return new Promise((resolve, reject) => {
      const request = send(
        url,
        {
          signal,
          agent: false,
          lookup: publicLookup(this.deps.resolve),
          headers: { "user-agent": USER_AGENT, accept },
        },
        resolve,
      );
      request.on("error", reject);
      request.end();
    });
  }

  /** The JSON of a source's API. A busy one is asked again, twice. */
  async json(address: string, signal: AbortSignal): Promise<unknown> {
    for (const pause of this.deps.pausesMs ?? PAUSES_MS) {
      try {
        return await this.jsonOnce(address, signal);
      } catch (error) {
        if (!passes(error) || signal.aborted) throw error;
      }
      await sleep(pause, undefined, { signal });
    }
    return this.jsonOnce(address, signal);
  }

  private async jsonOnce(
    address: string,
    signal: AbortSignal,
  ): Promise<unknown> {
    const timed = AbortSignal.any([
      signal,
      AbortSignal.timeout(JSON_TIMEOUT_MS),
    ]);
    const response = await this.open(address, "application/json", timed);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of response as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > JSON_BYTES)
        throw new VisualProblem("the source's answer is too large");
      chunks.push(chunk);
    }
    let answer: unknown;
    try {
      answer = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new BusySource("the source's answer could not be read");
    }
    // Wikimedia says it is busy inside a normal answer.
    const { error } = (answer ?? {}) as { error?: { code?: unknown } };
    if (/busy|maxlag|ratelimit|readonly/.test(String(error?.code ?? "")))
      throw new BusySource("the source is too busy");
    return answer;
  }

  /** Saves a file, never more than `maxBytes` of it. */
  async save(
    address: string,
    file: string,
    limits: {
      maxBytes: number;
      timeoutMs: number;
      types: RegExp;
      /** What to say of another type of file. */
      otherwise?: string;
    },
    signal: AbortSignal,
  ): Promise<void> {
    const timed = AbortSignal.any([
      signal,
      AbortSignal.timeout(limits.timeoutMs),
    ]);
    const response = await this.open(address, "*/*", timed);
    const type = response.headers["content-type"] ?? "";
    if (!limits.types.test(type)) {
      response.destroy();
      throw new VisualProblem(
        limits.otherwise ?? "the file is not an image or a video",
      );
    }
    let size = Number(response.headers["content-length"] ?? 0);
    const tooLarge = () => new VisualProblem("the file is too large");
    if (size > limits.maxBytes) {
      response.destroy();
      throw tooLarge();
    }
    size = 0;
    const counted = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (size > limits.maxBytes) done(tooLarge());
        else done(null, chunk);
      },
    });
    await pipeline(response, counted, createWriteStream(file), {
      signal: timed,
    });
  }
}
