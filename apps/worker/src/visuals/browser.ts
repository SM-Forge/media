import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { cliEnv } from "@media/agents";

/** One page of a browser: its commands, and the events it tells. */
export interface BrowserPage {
  send: (method: string, params?: object) => Promise<Record<string, unknown>>;
  on: (method: string, told: (params: Record<string, unknown>) => void) => void;
}
export type WithPage = <T>(
  options: { cwd: string; proxy: string; signal: AbortSignal },
  use: (page: BrowserPage) => Promise<T>,
) => Promise<T>;

/** Chrome's own flags for one short visit: nothing of a person in it, and one way out, the proxy. */
export function chromeArgs(profile: string, proxy: string): string[] {
  return [
    "--headless=new",
    "--remote-debugging-pipe",
    `--user-data-dir=${profile}`,
    `--proxy-server=${proxy}`,
    // Without this, Chrome goes straight to this machine's own addresses.
    "--proxy-bypass-list=<-loopback>",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--deny-permission-prompts",
    "--use-mock-keychain",
    "--password-store=basic",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-sync",
    "--disable-background-networking",
    "--disable-component-update",
    "--mute-audio",
    "--hide-scrollbars",
    "about:blank",
  ];
}

interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
}

/** Chrome's protocol over a pipe: one JSON message after another, each ended by a zero byte. No port is opened. */
export function overPipe(input: Writable, output: Readable) {
  let last = 0;
  let rest = "";
  const waiting = new Map<
    number,
    { ok: (r: Record<string, unknown>) => void; no: (e: Error) => void }
  >();
  const listeners: [string, (params: Record<string, unknown>) => void][] = [];
  const stop = (error: Error) => {
    for (const { no } of waiting.values()) no(error);
    waiting.clear();
  };
  output.setEncoding("utf8");
  output.on("data", (chunk: string) => {
    const parts = (rest + chunk).split("\0");
    rest = parts.pop()!;
    for (const part of parts) {
      const m = JSON.parse(part) as Message;
      if (m.method)
        for (const [name, told] of listeners)
          if (name === m.method) told(m.params ?? {});
      const wait = m.id === undefined ? undefined : waiting.get(m.id);
      if (!wait) continue;
      waiting.delete(m.id!);
      if (m.error) wait.no(new Error(m.error.message ?? "the browser refused"));
      else wait.ok(m.result ?? {});
    }
  });
  output.on("close", () => stop(new Error("the browser closed")));
  input.on("error", stop);
  return {
    stop,
    on: (method: string, told: (params: Record<string, unknown>) => void) =>
      void listeners.push([method, told]),
    send: (method: string, params: object = {}, sessionId?: string) =>
      new Promise<Record<string, unknown>>((ok, no) => {
        last += 1;
        waiting.set(last, { ok, no });
        input.write(
          `${JSON.stringify({ id: last, method, params, sessionId })}\0`,
        );
      }),
  };
}

/** Starts a fresh browser with an empty profile in the job's folder, and ends it with everything it started. */
export const withChrome =
  (path: () => Promise<string>): WithPage =>
  async ({ cwd, proxy, signal }, use) => {
    const command = await path();
    signal.throwIfAborted();
    const child = spawn(command, chromeArgs(cwd, proxy), {
      cwd,
      env: cliEnv(),
      detached: true,
      stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
    });
    const gone = new Promise<void>((done) => {
      child.on("exit", () => done());
      child.on("error", () => done());
    });
    const [, , , input, output] = child.stdio;
    const chrome = overPipe(input as Writable, output as Readable);
    const kill = () => {
      chrome.stop(new Error("the browser was stopped"));
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // It never started, or it is gone already.
      }
    };
    child.on("error", (error) => chrome.stop(error));
    signal.addEventListener("abort", kill, { once: true });
    try {
      await chrome.send("Browser.setDownloadBehavior", { behavior: "deny" });
      const { targetId } = await chrome.send("Target.createTarget", {
        url: "about:blank",
      });
      const { sessionId } = await chrome.send("Target.attachToTarget", {
        targetId,
        flatten: true,
      });
      return await use({
        send: (method, params) =>
          chrome.send(method, params, sessionId as string),
        on: chrome.on,
      });
    } finally {
      signal.removeEventListener("abort", kill);
      kill();
      await gone;
    }
  };
