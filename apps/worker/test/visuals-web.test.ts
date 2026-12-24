import { mkdtemp, readFile, rm } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type RequestListener,
  type Server,
} from "node:http";
import {
  connect,
  createServer as createSocketServer,
  type AddressInfo,
} from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { guardedProxy } from "../src/visuals/proxy.js";
import {
  isPublicAddress,
  publicAddresses,
  publicLookup,
  PublicWeb,
  webAddress,
} from "../src/visuals/web.js";

// V12-22, the owner's limits of 2026-12-24: public addresses only, never the
// home network; a limit on size and type (TRD §10.2).

const ALWAYS = new AbortController().signal;
const to =
  (...addresses: string[]) =>
  async () =>
    addresses.map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }));

describe("which addresses are public", () => {
  test.each([
    "93.184.215.14",
    "172.15.0.1",
    "172.32.0.1",
    "100.63.0.1",
    "2606:2800:21f:cb07::1",
  ])("%s is", (ip) => expect(isPublicAddress(ip)).toBe(true));

  test.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::1",
    "::",
    "fe80::1",
    "fd00::1",
    "::ffff:192.168.1.1",
    "64:ff9b::c0a8:101",
    "2002:c0a8:101::1",
    "2001:db8::1",
    "not an address",
  ])("%s is not", (ip) => expect(isPublicAddress(ip)).toBe(false));

  test("a name with one private address is refused as a whole", async () => {
    await expect(
      publicAddresses("a.test", to("93.184.215.14", "192.168.1.1")),
    ).rejects.toThrow("not a public web page");
    await expect(publicAddresses("a.test", to())).rejects.toThrow(
      "not a public",
    );
    await expect(
      publicAddresses("a.test", async () => {
        throw new Error("ENOTFOUND");
      }),
    ).rejects.toThrow("not found");
    for (const ip of ["93.184.215.14", "[2606:2800:21f:cb07::1]"])
      await expect(publicAddresses(ip, to("93.184.215.14"))).rejects.toThrow(
        "not a public",
      );
  });

  test("a connection gets the checked address itself", async () => {
    const ask = (addresses: string[], all: boolean) =>
      new Promise((done) =>
        publicLookup(to(...addresses))("a.test", { all }, (error, address) =>
          done(error?.message ?? address),
        ),
      );
    expect(await ask(["93.184.215.14"], false)).toBe("93.184.215.14");
    expect(await ask(["93.184.215.14"], true)).toEqual([
      { address: "93.184.215.14", family: 4 },
    ]);
    expect(await ask(["10.0.0.1"], true)).toContain("not a public");
  });

  test.each([
    "ftp://a.test/x",
    "file:///etc/passwd",
    "https://a.test:8443/",
    "https://me:pw@a.test/",
    "http://a.test:8080/",
  ])("%s is not opened", (url) =>
    expect(() => webAddress(url)).toThrow("not a public web page"),
  );
  test("http becomes https; no address says so", () => {
    expect(webAddress("http://a.test/x").href).toBe("https://a.test/x");
    expect(() => webAddress("the museum")).toThrow("no web address");
  });
});

describe("a download", () => {
  let server: Server;
  let folder: string;
  let answer: RequestListener;
  const asked: string[] = [];
  /** Sends every request to the test's own server, and keeps the address asked for. */
  const web = () =>
    new PublicWeb({
      pausesMs: [0, 0],
      request: (url, options, done) => {
        asked.push(url.href);
        const { port } = server.address() as AddressInfo;
        return httpRequest(
          `http://127.0.0.1:${port}${url.pathname}`,
          { ...options, lookup: undefined },
          done,
        );
      },
    });
  const save = (limits = {}) =>
    web().save(
      "https://a.test/file",
      join(folder, "file"),
      { maxBytes: 100, timeoutMs: 5_000, types: /^image\//, ...limits },
      ALWAYS,
    );
  beforeEach(async () => {
    asked.length = 0;
    folder = await mkdtemp(join(tmpdir(), "visuals-web-"));
    server = createServer((request, response) => answer(request, response));
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await rm(folder, { recursive: true, force: true });
  });

  test("follows a redirect and saves the file", async () => {
    answer = (request, response) =>
      request.url === "/file"
        ? response.writeHead(302, { location: "https://b.test/real" }).end()
        : response.writeHead(200, { "content-type": "image/png" }).end("ok");
    await save();
    expect(asked).toEqual(["https://a.test/file", "https://b.test/real"]);
    expect(await readFile(join(folder, "file"), "utf8")).toBe("ok");
  });

  test.each([
    ["https://192.168.1.1/admin", "not a public web page"],
    ["https://[::1]/", "not a public web page"],
    ["file:///etc/passwd", "not a public web page"],
    ["https://a.test/file", "round in circles"],
  ])("a redirect to %s is refused", async (location, why) => {
    answer = (_, response) => response.writeHead(302, { location }).end();
    await expect(save()).rejects.toThrow(why);
  });

  test("a file that is too large stops, announced or not", async () => {
    answer = (_, response) =>
      response
        .writeHead(200, { "content-type": "image/png", "content-length": 500 })
        .end("x".repeat(500));
    await expect(save()).rejects.toThrow("too large");
    answer = (_, response) => {
      response.writeHead(200, { "content-type": "image/png" });
      response.write("x".repeat(80));
      response.end("x".repeat(80));
    };
    await expect(save()).rejects.toThrow("too large");
  });

  test("another type, a refusal and a missing page say so", async () => {
    answer = (_, response) =>
      response.writeHead(200, { "content-type": "text/html" }).end("<p>");
    await expect(save()).rejects.toThrow("not an image or a video");
    answer = (_, response) => response.writeHead(403).end();
    await expect(save()).rejects.toThrow("refused it (403)");
    answer = (_, response) => response.writeHead(404).end();
    await expect(save()).rejects.toThrow("does not exist");
  });

  test("JSON is read, and what is not JSON says so", async () => {
    answer = (_, response) => response.end('{"a":1}');
    expect(await web().json("https://a.test/", ALWAYS)).toEqual({ a: 1 });
    answer = (_, response) => response.end("<html>");
    await expect(web().json("https://a.test/", ALWAYS)).rejects.toThrow(
      "could not be read",
    );
    answer = (_, response) => response.end("x".repeat(5 * 1024 * 1024));
    await expect(web().json("https://a.test/", ALWAYS)).rejects.toThrow(
      "too large",
    );
  });

  test("a busy source is asked again, twice; a clear refusal is not", async () => {
    const answers: [number, string][] = [
      [503, ""],
      [200, '{"error":{"code":"cirrussearch-too-busy-error"}}'],
      [200, '{"a":1}'],
    ];
    answer = (_, response) => {
      const [status, body] = answers.shift()!;
      response.writeHead(status).end(body);
    };
    expect(await web().json("https://a.test/", ALWAYS)).toEqual({ a: 1 });
    expect(asked).toHaveLength(3);
    answer = (_, response) => response.writeHead(429).end();
    await expect(web().json("https://a.test/", ALWAYS)).rejects.toThrow("429");
    expect(asked).toHaveLength(6);
    answer = (_, response) => response.writeHead(403).end();
    await expect(web().json("https://a.test/", ALWAYS)).rejects.toThrow("403");
    expect(asked).toHaveLength(7);
  });
});

describe("the browser's only way out", () => {
  /** What the proxy answers to `CONNECT target`, then to some bytes. */
  const tunnel = (address: string, target: string, say = "") =>
    new Promise<string>((done) => {
      const socket = connect(Number(new URL(address).port), "127.0.0.1");
      let got = "";
      let asked = false;
      socket.on("connect", () =>
        socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`),
      );
      socket.on("data", (chunk) => {
        got += chunk.toString();
        if (!asked && got.includes("200 Connection")) {
          asked = true;
          socket.write(say);
        }
      });
      socket.on("close", () => done(got));
      socket.on("error", () => done(got));
    });

  test.each([
    ["localhost:443", ["127.0.0.1"]],
    ["router.test:443", ["192.168.1.1"]],
    ["mixed.test:443", ["93.184.215.14", "10.0.0.1"]],
    ["192.168.1.1:443", ["93.184.215.14"]],
    ["a.test:22", ["93.184.215.14"]],
    ["a.test:80", ["93.184.215.14"]],
  ])("%s is refused", async (target, addresses) => {
    let opened = 0;
    const proxy = await guardedProxy({
      resolve: to(...addresses),
      open: (options) => {
        opened += 1;
        return connect(options);
      },
    });
    expect(await tunnel(proxy.address, target)).toContain("403 Forbidden");
    expect(opened).toBe(0);
    await proxy.close();
  });

  test("a public site gets a tunnel to the checked address, until the page has loaded enough", async () => {
    const site = createSocketServer((socket) => {
      socket.on("error", () => {});
      socket.on("data", () => socket.end("hello"));
    });
    await new Promise<void>((ready) => site.listen(0, "127.0.0.1", ready));
    const asked: unknown[] = [];
    const proxy = await guardedProxy({
      resolve: to("93.184.215.14"),
      maxBytes: 5,
      open: (options) => {
        asked.push(options);
        return connect((site.address() as AddressInfo).port, "127.0.0.1");
      },
    });
    expect(await tunnel(proxy.address, "a.test:443", "hi")).toContain("200");
    expect(asked).toEqual([{ host: "93.184.215.14", port: 443 }]);
    // Its five bytes are spent.
    expect(await tunnel(proxy.address, "a.test:443", "hi")).toContain("403");
    expect((await fetch(proxy.address)).status).toBe(403);
    await proxy.close();
    await new Promise((done) => site.close(done));
  });
});
