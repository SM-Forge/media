/**
 * The words that depend on where the worker runs, all in one place (POC-7): a
 * Mac can sleep, a server does not. `server` is what `GET /api/status` says of
 * the worker last heard from; with none ever seen, the Mac's words.
 */
const MAC = {
  /** What happened to a Studio that was not there at an hour. */
  gone: "asleep or off",
  yours: "your Mac",
  /** After a day's note that the Studio was not there. */
  keepOpen: " Keep the Mac open and plugged in at night.",
  /** Where a video is planned for tonight; nothing on a server. */
  plugIn: "Leave the Mac plugged in and open.",
  /** Whether full auto warns that the machine must not sleep. */
  sleeps: true,
  fullAuto: ". This Mac has to be awake",
  instagram: " For Instagram, the Studio’s computer has to be awake then.",
  posting: " This Mac has to be awake then;",
  /** After "Nothing goes out until you say yes": why it is the choice for now. */
  whyYes: " The choice until the Studio runs on a machine that is always on.",
  /** Under the choice of what a finished video does. */
  yesIsBest:
    "“Waits for your yes” is best until the Studio runs on a machine that is always on.",
};

const SERVER: typeof MAC = {
  gone: "off",
  yours: "your server",
  keepOpen: "",
  plugIn: "",
  sleeps: false,
  fullAuto: "",
  instagram: "",
  posting: "",
  whyYes: "",
  yesIsBest: "",
};

export type HostWords = typeof MAC;

export const hostWords = (server = false): HostWords => (server ? SERVER : MAC);
