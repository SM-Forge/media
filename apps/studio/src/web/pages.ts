import { PRODUCT_NAME } from "@media/schema";
import { useLocation } from "@tanstack/react-router";
import { useEffect } from "react";
import type { IconName } from "./icons.js";

/** Every page of the menu. A page appears here once it exists (PRD FR-UI-9). */
export const PAGES = [
  { to: "/inbox", label: "Inbox", icon: "inbox" },
  { to: "/autopilot", label: "Autopilot", icon: "bolt" },
  {
    to: "/videos",
    label: "Videos",
    icon: "film",
    note: "Every video, and the step it is at",
  },
  { to: "/calendar", label: "Calendar", icon: "calendar" },
  {
    to: "/topics",
    label: "Topics",
    icon: "radar",
    note: "Ideas found for your channels",
  },
  {
    to: "/voices",
    label: "Voices",
    icon: "mic",
    note: "Tune a voice, try it, use it on a channel",
  },
  {
    to: "/avatars",
    label: "Avatars",
    icon: "smile",
    note: "The face that speaks for each channel",
  },
  {
    to: "/library",
    label: "Library",
    icon: "layers",
    note: "Music, sounds, pictures and logos",
  },
  {
    to: "/channels",
    label: "Channels",
    icon: "broadcast",
    note: "Look, language, rules and sources",
  },
  {
    to: "/activity",
    label: "Activity",
    icon: "history",
    note: "What happened, when, and who did it",
  },
  {
    to: "/settings",
    label: "Settings",
    icon: "sliders",
    note: "Agents, storage and Telegram",
  },
] as const satisfies readonly {
  to: string;
  label: string;
  icon: IconName;
  /** On a phone the page is under More, with this line. */
  note?: string;
}[];

type Page = (typeof PAGES)[number];
/** The pages of a phone's bottom bar, in the order of the menu. */
export const BAR_PAGES = PAGES.filter(
  (p): p is Exclude<Page, { note: string }> => !("note" in p),
);
/** The others, under More. */
export const MORE_PAGES = PAGES.filter(
  (p): p is Extract<Page, { note: string }> => "note" in p,
);

/** The browser's tab: the page, its section and the product. */
export function useDocumentTitle(title: string): void {
  const { pathname } = useLocation();
  const section = PAGES.find((p) => pathname.startsWith(`${p.to}/`))?.label;
  useEffect(() => {
    // An avatar has its channel's name: the section tells their tabs apart.
    document.title = [title, section, PRODUCT_NAME].filter(Boolean).join(" · ");
  }, [title, section]);
}
