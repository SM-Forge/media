import type { IconName } from "./icons.js";

/** Every page of the menu. A page appears here once it exists (PRD FR-UI-9). */
export const PAGES = [
  { to: "/inbox", label: "Inbox", icon: "inbox" },
  { to: "/videos", label: "Videos", icon: "film" },
  { to: "/calendar", label: "Calendar", icon: "calendar" },
  { to: "/topics", label: "Topics", icon: "radar" },
  { to: "/voices", label: "Voices", icon: "mic" },
  { to: "/avatars", label: "Avatars", icon: "smile" },
  { to: "/library", label: "Library", icon: "layers" },
  { to: "/channels", label: "Channels", icon: "broadcast" },
  { to: "/activity", label: "Activity", icon: "history" },
  { to: "/settings", label: "Settings", icon: "sliders" },
] as const satisfies readonly { to: string; label: string; icon: IconName }[];
