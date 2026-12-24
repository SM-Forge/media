import { fileURLToPath } from "node:url";
import type { SimpleIcon } from "simple-icons";

// Node-only helpers (`@media/scenes/node`): never imported by a browser bundle.

/**
 * The Remotion bundle of `render/root.tsx`, built with the package
 * (`npm run build -w @media/scenes`), so the worker renders without
 * bundling at run time. Works from `src/` and from `dist/`.
 */
export function renderBundleDir(): string {
  return fileURLToPath(new URL("../dist/bundle/", import.meta.url));
}

export interface LogoFile {
  title: string;
  /** The brand's page the drawing was made from. */
  source: string;
  /** A square SVG in the brand's own colour. */
  svg: string;
  size: number;
}

const LOGO_SIZE = 1024;
const plainName = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replaceAll("+", "plus")
    .replaceAll(/\b(the|official|logo|of)\b/g, "")
    .replaceAll(/[^a-z0-9]/g, "");

/**
 * The logo of any brand Simple Icons has (CC0 drawings; the trademarks stay
 * their owners'), found by its exact name. Read only when asked: the whole
 * set is large, and the scenes ship their own short list.
 */
export async function findLogo(name: string): Promise<LogoFile | undefined> {
  const wanted = plainName(name);
  if (!wanted) return undefined;
  const icons = Object.values(await import("simple-icons")).filter(
    (i): i is SimpleIcon => "path" in i,
  );
  const icon = icons.find(
    (i) => plainName(i.title) === wanted || i.slug === wanted,
  );
  if (!icon) return undefined;
  const { title, source, hex, path } = icon;
  return {
    title,
    source,
    size: LOGO_SIZE,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${LOGO_SIZE}" height="${LOGO_SIZE}"><path fill="#${hex}" d="${path}"/></svg>`,
  };
}
