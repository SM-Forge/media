import { mkdtemp, readdir, rm } from "node:fs/promises";
import {
  createServer,
  request as httpRequest,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { Added, Candidate, Download } from "../src/sounds/library.js";
import type { Moment } from "../src/sounds/moments.js";
import {
  libraryLicence,
  onlineSounds,
  SOUND_LIMITS,
  usable,
  type OnlineReport,
} from "../src/sounds/online.js";
import { PublicWeb } from "../src/visuals/web.js";

// V12-33, PRD FR-SD-5: a sound the library lacks, looked for on Wikimedia
// Commons within the owner's limits (AGENTS.md).

/** A file as the Commons API describes it. */
const page = (pageid: number, over: object = {}, stated: object = {}) => ({
  pageid,
  index: pageid,
  title: `File:Door creaking ${pageid}.ogg`,
  imageinfo: [
    {
      url: `https://upload.wikimedia.org/${pageid}.ogg`,
      descriptionurl: `https://commons.wikimedia.org/wiki/File:Door_${pageid}.ogg`,
      mime: "application/ogg",
      size: 40_000,
      duration: 3.2,
      extmetadata: {
        License: { value: "cc-by-4.0" },
        Artist: { value: "<a href='x'>Ann Foley</a>" },
        ...stated,
      },
      ...over,
    },
  ],
});
const answerOf = (...pages: object[]) => ({ query: { pages } });
const licence = (value: string) => ({ License: { value } });

describe("what may be used", () => {
  test("a free, short recording, with who to credit", () => {
    expect(usable(answerOf(page(7)))).toEqual([
      {
        about: {
          sound: "commons-7",
          title: "Door creaking 7",
          collection: "Ann Foley",
          source: "Wikimedia Commons",
          licence: "CC-BY-4.0",
          credit: "Ann Foley",
          page: "https://commons.wikimedia.org/wiki/File:Door_7.ogg",
        },
        address: "https://upload.wikimedia.org/7.ogg",
      },
    ]);
    // The best answers of the search first.
    const ids = usable(answerOf(page(3), page(1), page(2)));
    expect(ids.map((f) => f.about.sound)).toEqual([
      "commons-1",
      "commons-2",
      "commons-3",
    ]);
  });

  test.each([
    ["share-alike", {}, licence("cc-by-sa-4.0")],
    ["non-commercial", {}, licence("cc-by-nc-4.0")],
    ["no licence at all", {}, licence("")],
    ["not free, whatever its licence says", {}, { NonFree: { value: "true" } }],
    ["a name is owed and none is given", {}, { Artist: { value: "" } }],
    ["a score, not a recording", { mime: "audio/midi" }, {}],
    ["a video", { mime: "video/webm" }, {}],
    ["too long", { duration: 200 }, {}],
    ["of no known length", { duration: undefined }, {}],
    ["too large", { size: SOUND_LIMITS.maxBytes + 1 }, {}],
  ])("not one that is %s", (_, over, stated) =>
    expect(usable(answerOf(page(1, over, stated)))).toEqual([]),
  );

  test("not a word read aloud, nor an answer that makes no sense", () => {
    for (const title of [
      "File:LL-Q1860 (eng)-Ann-door.wav",
      "File:En-us-door.ogg",
      "File:Door (pronunciation).ogg",
    ])
      expect(usable(answerOf({ ...page(1), title }))).toEqual([]);
    for (const answer of [null, {}, { query: { pages: [{}] } }, "busy"])
      expect(usable(answer)).toEqual([]);
  });

  test.each([
    ["pd", "public-domain"],
    ["cc0", "CC0-1.0"],
    ["cc-by-3.0-us", "CC-BY-3.0"],
    // The library has no name for it: left out rather than guessed.
    ["cc-by-2.0", undefined],
    ["cc-by-sa-3.0", undefined],
  ])("%s is %s in the library", (code, name) =>
    expect(libraryLicence(code)).toBe(name),
  );
});

describe("a search", () => {
  let server: Server;
  let folder: string;
  let asked: URL[];
  let reports: OnlineReport[];
  let heard: {
    moments: { id: string; sounds: string[] }[];
    sounds: Download[];
  };
  let answer: (url: URL, response: ServerResponse) => void;
  const OGG = Buffer.concat([Buffer.from("OggS"), Buffer.alloc(60)]);
  const file = (response: ServerResponse, bytes = OGG, type = "audio/ogg") =>
    response.writeHead(200, { "content-type": type }).end(bytes);
  /** Commons, played: each search finds these; each file is a recording. */
  const finds =
    (...pages: object[]): typeof answer =>
    (url, response) =>
      url.hostname === "commons.wikimedia.org"
        ? response.end(JSON.stringify(answerOf(...pages)))
        : file(response);

  beforeEach(async () => {
    asked = [];
    reports = [];
    heard = { moments: [], sounds: [] };
    folder = await mkdtemp(join(tmpdir(), "sounds-online-"));
    server = createServer((request, response) =>
      answer(new URL(request.headers["x-asked"] as string), response),
    );
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await rm(folder, { recursive: true, force: true });
  });

  const web = () =>
    new PublicWeb({
      pausesMs: [0, 0],
      request: (url, options, done) => {
        asked.push(url);
        const { port } = server.address() as AddressInfo;
        return httpRequest(
          `http://127.0.0.1:${port}/`,
          { ...options, lookup: undefined, headers: { "x-asked": url.href } },
          done,
        );
      },
    });
  const moment = (id: string, titles = ["door creak"]): Moment => ({
    ...{
      id,
      titles,
      names: ["old door creak"],
      hear: "an old door creaks open",
      why: "",
    },
    ...{ atMs: 0, shape: "hit", seconds: 1, level: "normal" },
  });
  const proposed = (d: Download): Candidate => ({
    ...{ sound: d.sound, title: d.title, collection: d.collection },
    ...{ source: d.source, licence: d.licence, credit: d.credit, page: d.page },
    ...{ by: "ear", at: 0, seconds: 3 },
  });
  /** The library's ear, played: everything fits. */
  const library = {
    add: async (
      moments: readonly { id: string; sounds: string[] }[],
      sounds: readonly Download[],
    ): Promise<Added> => {
      heard = { moments: [...moments], sounds: [...sounds] };
      return {
        found: Object.fromEntries(
          moments.map((m) => [
            m.id,
            m.sounds.map((s) => proposed(sounds.find((d) => d.sound === s)!)),
          ]),
        ),
        refused: {},
      };
    },
  };
  const run = (
    moments = [moment("m1")],
    {
      without = [] as string[],
      signal = new AbortController().signal,
      ear = library as { add: typeof library.add },
    } = {},
  ) =>
    onlineSounds(
      { web: web(), pauseMs: 0, say: (r) => reports.push(r) },
      ear,
      moments,
      without,
      folder,
      signal,
    );

  test("downloads what it finds and has it heard before it is proposed", async () => {
    answer = finds(page(1), page(2, {}, licence("cc-by-sa-4.0")), page(3));
    const found = await run();
    expect(found.m1!.map((c) => c.sound)).toEqual(["commons-1", "commons-3"]);
    expect(heard.sounds.map((s) => s.file)).toEqual([
      "commons-1.raw",
      "commons-3.raw",
    ]);
    expect(await readdir(folder)).toEqual(["commons-1.raw", "commons-3.raw"]);
    expect(asked[0]!.searchParams.get("gsrsearch")).toBe(
      "intitle:door intitle:creak filetype:audio",
    );
    expect(reports).toEqual([
      { moments: 1, downloaded: 2, proposed: 2, problems: [] },
    ]);
  });

  test("a sound two moments want is downloaded once; a banned or recent one never", async () => {
    answer = finds(page(1), page(2));
    const found = await run([moment("m1"), moment("m2")], {
      without: ["commons-2"],
    });
    expect(Object.values(found).map((all) => all.map((c) => c.sound))).toEqual([
      ["commons-1"],
      ["commons-1"],
    ]);
    expect(
      asked.filter((u) => u.hostname === "upload.wikimedia.org"),
    ).toHaveLength(1);
  });

  test.each<[string, string, (response: ServerResponse) => void]>([
    [
      "a page instead of a sound",
      "the file is not a sound",
      (r) => file(r, OGG, "text/html"),
    ],
    [
      "a file that only calls itself a sound",
      "the file is not a sound",
      (r) => file(r, Buffer.from("<html>not a sound</html>")),
    ],
    [
      "a file too large",
      "the file is too large",
      (r) =>
        r
          .writeHead(200, {
            "content-type": "audio/ogg",
            "content-length": SOUND_LIMITS.maxBytes + 1,
          })
          .end(),
    ],
    [
      "a private address",
      "the address is not a public web page",
      (r) => r.writeHead(302, { location: "https://192.168.1.1/a.ogg" }).end(),
    ],
  ])("%s is refused, and the next one is used", async (_, why, bad) => {
    const good = finds(page(1), page(2));
    answer = (url, response) =>
      url.pathname === "/1.ogg" ? bad(response) : good(url, response);
    const found = await run();
    expect(found.m1!.map((c) => c.sound)).toEqual(["commons-2"]);
    expect(reports[0]!.problems).toEqual([why]);
  });

  test("a search that is too busy stops there: the moments stay silent", async () => {
    answer = (_, response) =>
      response.end(
        JSON.stringify({ error: { code: "cirrussearch-too-busy-error" } }),
      );
    expect(await run([moment("m1"), moment("m2")])).toEqual({});
    // Asked again twice, for the first moment only.
    expect(asked).toHaveLength(3);
    expect(reports[0]!.problems).toEqual(["the source is too busy"]);
  });

  test("downloads that cannot be heard are not proposed", async () => {
    answer = finds(page(1));
    const ear = {
      add: async () => {
        throw new Error("no model");
      },
    };
    expect(await run([moment("m1")], { ear })).toEqual({});
    expect(reports[0]!.problems).toEqual(["the downloads could not be heard"]);
  });

  test("a cancelled job stops", async () => {
    const stop = new AbortController();
    answer = (url, response) => {
      stop.abort(new Error("stopped"));
      finds(page(1))(url, response);
    };
    await expect(run([moment("m1")], { signal: stop.signal })).rejects.toThrow(
      "stopped",
    );
    expect(reports).toEqual([]);
  });
});
