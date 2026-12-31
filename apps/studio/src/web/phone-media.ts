// What "a phone" is, said once (PRD FR-UI-12, FR-UI-13). phone.ts asks it for
// the components. The style sheets ask it by name, `@media (--phone)`:
// `phoneMedia` below puts the question there when the pages are built.

/**
 * A finger is what points, and the screen is under 600 px on its shorter side:
 * so it is a phone, however it is held. The screen is asked, not the window,
 * because an open keyboard makes the window low, also on a tablet, and leaves
 * the screen as it is. A computer points with a mouse, in a low window too.
 */
const HELD =
  "(pointer: coarse) and ((device-width < 600px) or (device-height < 600px))";

/** That, or a window under 768 px wide. */
export const PHONE = `((width < 768px) or (${HELD}))`;

const COMPUTER = `((width >= 768px) and (not (${HELD})))`;

/**
 * Where the panels at the sides fold: the menu (236), both panels (252 and
 * 320) and a middle that can be read need 1280 px. The menu counts as open, so
 * that closing it moves no panel.
 */
export const FOLDS = `((768px <= width < 1280px) and (not (${HELD})))`;

/**
 * A phone on its side: much wider than high. Upright it never gets there, not
 * even with its keyboard open.
 */
const SIDEWAYS = `(${PHONE} and (min-aspect-ratio: 3/2))`;

const NAMES: Record<string, string> = {
  "(--phone)": PHONE,
  "(--computer)": COMPUTER,
  "(--folds)": FOLDS,
  "(--sideways)": SIDEWAYS,
};

/** What a style sheet asks, with each name replaced. */
export const named = (query: string) =>
  query.replace(/\(--[\w-]+\)/g, (name) => {
    const media = NAMES[name];
    if (!media) throw new Error(`No window is called ${name}`);
    return media;
  });

/** For PostCSS (vite.config.ts), after it put the imported files in. */
export const phoneMedia = {
  postcssPlugin: "phone-media",
  AtRule: {
    media: (rule: { params: string }) => {
      const params = named(rule.params);
      if (params !== rule.params) rule.params = params;
    },
  },
};
