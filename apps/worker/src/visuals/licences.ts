export interface Licence {
  name: string;
  url?: string;
}

/** What a page view is: never a licence, a short view of the source as proof. */
export const PAGE_VIEW = "Short view of the source page";

const CC0: Licence = {
  name: "CC0",
  url: "https://creativecommons.org/publicdomain/zero/1.0/",
};
const PUBLIC_DOMAIN: Licence = { name: "Public domain" };

/**
 * A Creative Commons code (`cc-by-sa-3.0`, `by 2.0`, `cc0`, `pd-usgov`) as a
 * licence the owner allows (2026-12-24): public domain, CC0, CC BY and CC
 * BY-SA. Undefined for the rest: non-commercial, no-derivatives, GFDL alone,
 * unknown.
 */
export function freeLicence(code: string): Licence | undefined {
  const c = code
    .trim()
    .toLowerCase()
    .replaceAll(/[\s_]+/g, "-");
  if (/^(cc-?)?(cc0|zero)(-1\.0)?$/.test(c)) return CC0;
  if (/^(cc-)?(pd|pdm|public-domain)(-|$)/.test(c)) return PUBLIC_DOMAIN;
  const [, kind, version = "4.0", place] =
    /^(?:cc-)?(by|by-sa)(?:-(\d\.\d))?(?:-([a-z]{2,3}))?$/.exec(c) ?? [];
  if (!kind) return undefined;
  return {
    name: `CC ${kind.toUpperCase()} ${version}${place ? ` ${place.toUpperCase()}` : ""}`,
    url: `https://creativecommons.org/licenses/${kind}/${version}/${place ? `${place}/` : ""}`,
  };
}
