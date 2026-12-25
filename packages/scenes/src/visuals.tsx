import type { Visual } from "@media/schema";
import { createContext, useContext, type ReactNode } from "react";

/** A picture, clip or page of the research, and where it plays from (V12-25). */
export interface SceneVisual extends Visual {
  url: string;
}

const VisualsContext = createContext<readonly SceneVisual[]>([]);

export function VisualsProvider({
  visuals,
  children,
}: {
  visuals: readonly SceneVisual[];
  children: ReactNode;
}) {
  return (
    <VisualsContext.Provider value={visuals}>
      {children}
    </VisualsContext.Provider>
  );
}

/** What a scene's `visual` names; undefined where there is none (Library, tests). */
export function useVisual(
  id: string | null | undefined,
): SceneVisual | undefined {
  const visuals = useContext(VisualsContext);
  return id ? visuals.find((v) => v.assetId === id) : undefined;
}

export function useVisuals(ids: readonly string[]): SceneVisual[] {
  const visuals = useContext(VisualsContext);
  return visuals.filter((v) => ids.includes(v.assetId));
}

const WHAT: Record<Visual["kind"], string> = {
  page: "Source",
  image: "Photo",
  video: "Footage",
  logo: "Logo",
};
const NAMES: Record<string, string> = {
  "commons.wikimedia.org": "Wikimedia Commons",
  "www.flickr.com": "Flickr",
};
const MAX_CREDIT = 44;

const siteOf = (source: string): string => {
  const { host } = new URL(source);
  return NAMES[host] ?? host.replace(/^www\./, "");
};

function creditOf(v: Visual): string {
  const named = v.credit
    ?.replace(/["“”]/g, "")
    // Wikimedia's notes and roles around the name: "(Uploader of…)", "Photographer:".
    .replace(/\s*\([^)]*(?:\)|$)/g, "")
    .replace(/(^|,\s*)[\p{L}/ ]{4,30}:\s*/gu, "$1")
    .replace(/[()]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (v.kind === "page" || !named || /^unknown/i.test(named))
    return siteOf(v.source);
  return named.length > MAX_CREDIT
    ? `${named.slice(0, MAX_CREDIT - 1).trimEnd()}…`
    : named;
}

/** What the source line says: who made it, and why it may be shown (FR-LIB-3). */
export function sourceLine(
  visuals: readonly Visual[],
  note?: string | null,
): string | null {
  const groups = new Map<string, Set<string>>();
  for (const v of visuals) {
    const what =
      visuals.filter((o) => o.kind === v.kind).length > 1 && v.kind === "image"
        ? "Photos"
        : WHAT[v.kind];
    const licence = v.kind === "page" || v.kind === "logo" ? "" : v.licence;
    const said = [creditOf(v), licence].filter(Boolean).join(", ");
    groups.set(what, (groups.get(what) ?? new Set()).add(said));
  }
  const parts = [...groups].map(([k, who]) => `${k}: ${[...who].join(" · ")}`);
  if (note) parts.push(`Source: ${note}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}
