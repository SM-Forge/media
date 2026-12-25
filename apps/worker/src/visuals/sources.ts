import { decode } from "../trends/feed.js";
import { freeLicence, type Licence } from "./licences.js";
import { VisualProblem } from "./problem.js";
import { webAddress, type PublicWeb } from "./web.js";

// Where an image or a clip may come from (FR-RS-2): libraries whose own API
// states the licence of a file. The agent's word is never enough.

export interface SourceFile {
  /** The file itself. */
  file: string;
  /** The page people can open. */
  page: string;
  licence: Licence;
  credit: string | null;
}

type Json = Record<string, unknown>;
const object = (value: unknown): Json =>
  typeof value === "object" && value !== null ? (value as Json) : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const string = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** The words of a piece of HTML, on one line. */
function words(html: string): string {
  return decode(html.replaceAll(/<[^>]{0,2000}>/g, " "))
    .replaceAll(/\s+/g, " ")
    .trim();
}

/** A name as people write it: once, without the notes of who uploaded it. */
function person(html: string): string {
  const name = words(html)
    .replace(/\s*\((?:uploader|original|transferred)\b.*$/i, "")
    .replaceAll(/^["\s]+|["\s]+$/g, "");
  const half = name.slice(0, name.length / 2).trim();
  return half && name === `${half} ${half}` ? half : name;
}
const credit = (...names: string[]): string | null =>
  names.map(person).filter(Boolean).join(", ").slice(0, 200).trim() || null;

const NOT_FREE = "its licence does not allow it";
const NO_FILE = "the file does not exist there";

/** The width asked for: enough for a full 1080 × 1920 picture with some room to move. */
const COMMONS_WIDTH = 1920;

/** `File:…` on Wikimedia Commons, or on a Wikipedia that shows it. */
function commonsTitle(url: URL): string | undefined {
  const path = decodeURIComponent(url.pathname);
  if (/(^|\.)(wikimedia|wikipedia)\.org$/.test(url.hostname)) {
    const page = /^\/wiki\/(?:File|Fichier|Datei|Image):(.+)$/i.exec(path);
    if (page) return page[1];
    const file = /^\/wikipedia\/commons\/(?:thumb\/)?\w\/\w\w\/([^/]+)/.exec(
      path,
    );
    if (file) return file[1];
  }
  return undefined;
}

/** The files of an answer of the Commons API, with what it states of each. */
export function commonsFiles(answer: unknown) {
  return list(object(object(answer).query).pages).map((value) => {
    const page = object(value);
    const info = object(list(page.imageinfo)[0]);
    const meta = object(info.extmetadata);
    const stated = (key: string) => string(object(meta[key]).value);
    return {
      id: Number(page.pageid),
      /** Its place in a search. */
      rank: Number(page.index ?? 0),
      title: string(page.title),
      address: string(info.url),
      page: string(info.descriptionurl),
      mime: string(info.mime),
      bytes: Number(info.size ?? 0),
      seconds: Number(info.duration ?? 0),
      /** The code of its licence (`cc-by-4.0`), then its short name; none when it says it is not free. */
      licences: stated("NonFree")
        ? []
        : [stated("License"), stated("LicenseShortName")],
      credit: credit(stated("Artist")),
    };
  });
}

async function commons(
  web: PublicWeb,
  title: string,
  signal: AbortSignal,
): Promise<SourceFile> {
  const query = new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    titles: `File:${title}`,
    prop: "imageinfo",
    iiprop: "url|mime|extmetadata",
    iiurlwidth: String(COMMONS_WIDTH),
  });
  const answer = object(
    await web.json(`https://commons.wikimedia.org/w/api.php?${query}`, signal),
  );
  const page = object(list(object(answer.query).pages)[0]);
  const info = object(list(page.imageinfo)[0]);
  const file = string(info.url);
  if (!file) throw new VisualProblem(NO_FILE);
  const meta = object(info.extmetadata);
  const value = (key: string) => string(object(meta[key]).value);
  const licence = value("NonFree")
    ? undefined
    : (freeLicence(value("License")) ?? freeLicence(value("LicenseShortName")));
  if (!licence) throw new VisualProblem(NOT_FREE);
  return {
    // A picture in a usable size and format (Commons turns SVG and TIFF into one).
    file: string(info.mime).startsWith("image/")
      ? string(info.thumburl) || file
      : file,
    page: string(info.descriptionurl) || file,
    licence,
    credit: credit(value("Artist")),
  };
}

function nasaId(url: URL): string | undefined {
  const path = decodeURIComponent(url.pathname);
  if (/^images(-assets)?\.nasa\.gov$/.test(url.hostname))
    return (
      /^\/details[/-](.+?)(?:\.html)?\/?$/.exec(path)?.[1] ??
      /^\/(?:image|video)\/([^/]+)\//.exec(path)?.[1]
    );
  return undefined;
}

/** The sizes NASA offers, the most useful one first; the original may be huge. */
const NASA_SIZES = [/~large\.\w+$/, /~medium\.\w+$/, /~orig\.\w+$/];
const NASA_FILE = /\.(jpe?g|png|mp4)$/i;

/**
 * NASA's own media is not copyrighted, but its library also holds work of
 * others, which it says in words. So any claim leaves the file out.
 */
async function nasa(
  web: PublicWeb,
  id: string,
  signal: AbortSignal,
): Promise<SourceFile> {
  const api = "https://images-api.nasa.gov";
  const key = encodeURIComponent(id);
  const found = object(await web.json(`${api}/search?nasa_id=${key}`, signal));
  const data = object(
    list(object(list(object(found.collection).items)[0]).data)[0],
  );
  if (!data.nasa_id) throw new VisualProblem(NO_FILE);
  const told = [
    data.title,
    data.description,
    data.photographer,
    data.secondary_creator,
  ].map(string);
  if (told.some((t) => /©|\(c\)|copyright|rights reserved|getty/i.test(t)))
    throw new VisualProblem(NOT_FREE);
  const files = list(
    object(object(await web.json(`${api}/asset/${key}`, signal)).collection)
      .items,
  )
    .map((item) => string(object(item).href))
    .filter((href) => NASA_FILE.test(href));
  const file = NASA_SIZES.map((size) => files.find((f) => size.test(f))).find(
    Boolean,
  );
  if (!file) throw new VisualProblem(NO_FILE);
  return {
    file,
    page: `https://images.nasa.gov/details/${key}`,
    licence: {
      name: "NASA media, not copyrighted",
      url: "https://www.nasa.gov/nasa-brand-center/images-and-media/",
    },
    credit: credit("NASA", told[2]!, told[3]!),
  };
}

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/;

/** Openverse: an index of free images from museums, Flickr and more, by the makers of WordPress. */
async function openverse(
  web: PublicWeb,
  id: string,
  signal: AbortSignal,
): Promise<SourceFile> {
  const image = object(
    await web.json(`https://api.openverse.org/v1/images/${id}/`, signal),
  );
  const file = string(image.url);
  if (!file) throw new VisualProblem(NO_FILE);
  const licence = freeLicence(
    `${string(image.license)} ${string(image.license_version)}`.trim(),
  );
  if (!licence) throw new VisualProblem(NOT_FREE);
  return {
    file,
    page:
      string(image.foreign_landing_url) || `https://openverse.org/image/${id}`,
    licence,
    credit: credit(string(image.creator)),
  };
}

/** The file behind an idea's address, with the licence its library states. */
export async function sourceFile(
  web: PublicWeb,
  address: string,
  signal: AbortSignal,
): Promise<SourceFile> {
  const url = webAddress(address);
  let title, id;
  try {
    title = commonsTitle(url);
    id = nasaId(url);
  } catch {
    throw new VisualProblem(NO_FILE); // a broken %-code in the address
  }
  if (title) return commons(web, title, signal);
  if (id) return nasa(web, id, signal);
  const uuid = /^(api\.)?openverse\.org$/.test(url.hostname)
    ? UUID.exec(url.pathname)?.[0]
    : undefined;
  if (uuid) return openverse(web, uuid, signal);
  throw new VisualProblem("nothing there states a licence we can check");
}
