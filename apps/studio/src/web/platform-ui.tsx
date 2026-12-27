import {
  PLATFORM_LABELS,
  PublishPackOutput,
  type Platform,
  type SafeZone,
  type VideoDetail,
} from "@media/schema";
import type { CSSProperties, ReactNode } from "react";
import { Icon, type IconName } from "./icons.js";
import { useKept, useRemembered } from "./player.js";

// What a platform's app lays over a video, drawn over the preview and the
// final (TRD §8): plain shapes and general icons, no artwork of a platform.

/** In px of the 1080 × 1920 video: left, top, width, height. */
type Box = readonly [x: number, y: number, width: number, height: number];

interface PlatformScreen {
  /** The app fills a tall phone: this much of each side is not on the screen. */
  cut: number;
  /** How far the app darkens the top and the bottom. */
  shade: { top: number; bottom: number };
  /** The phone's own clock and signs. */
  phone: readonly Box[];
  /** Buttons at the top: the middle of each. */
  top?: { y: number; size: number; icons: readonly [IconName, x: number][] };
  /** The column of buttons: the middle of each icon and of the count under it. */
  column: {
    x: number;
    size: number;
    count: { width: number; height: number };
    icons: readonly [IconName, y: number, count?: number][];
    /** The square of the sound's picture. */
    picture?: Box;
  };
  account: {
    /** Of the round picture; the name and the button follow it. */
    box: Box;
    font: number;
    gaps: readonly [name: number, button: number];
    button: { label: string; width: number; height: number; filled: boolean };
  };
  /** One line, and what does not fit is cut. */
  caption: { box: Box; font: number };
  progress: Box;
  /** The app's own bar, where it lies over the video and not under it. */
  bar?: { box: Box; icons: readonly number[]; size: number };
}

/**
 * Measured on 2026-12-27 from full-screen screenshots of an iPhone with a
 * screen of 402 × 874 points. Another platform is one more entry.
 */
const SCREENS: Partial<Record<Platform, PlatformScreen>> = {
  // The video is as tall as the screen. With the counts under the buttons,
  // which a post without any does not have: they push the column up.
  instagram: {
    cut: 97,
    shade: { top: 0, bottom: 220 },
    phone: [
      [216, 44, 96, 31],
      [726, 44, 178, 31],
    ],
    column: {
      x: 920,
      size: 60,
      count: { width: 60, height: 17 },
      icons: [
        ["heart", 901, 963],
        ["bubble", 1046, 1107],
        ["repeat", 1196, 1265],
        ["send", 1351, 1410],
        ["bookmark", 1500, 1560],
        ["lines", 1644],
      ],
    },
    account: {
      box: [130, 1543, 75, 75],
      font: 30,
      gaps: [18, 26],
      button: { label: "Follow", width: 122, height: 50, filled: false },
    },
    caption: { box: [131, 1636, 698, 44], font: 31 },
    progress: [131, 1716, 819, 4],
    bar: {
      box: [206, 1762, 668, 102],
      icons: [286, 413, 540, 666, 793],
      size: 42,
    },
  },
  // The video ends where the app's bar begins.
  youtube_shorts: {
    cut: 45,
    shade: { top: 250, bottom: 420 },
    phone: [
      [179, 49, 107, 35],
      [748, 49, 198, 35],
    ],
    top: {
      y: 192,
      size: 58,
      icons: [
        ["message", 745],
        ["search", 855],
        ["more", 966],
      ],
    },
    column: {
      x: 962,
      size: 58,
      count: { width: 75, height: 20 },
      icons: [
        ["heart", 1132, 1182],
        ["message", 1268, 1323],
        ["bookmark", 1407, 1459],
        ["share", 1545, 1597],
        ["refresh", 1683, 1735],
      ],
      picture: [925, 1801, 73, 73],
    },
    account: {
      box: [82, 1750, 73, 73],
      font: 34,
      gaps: [19, 21],
      button: { label: "Subscribe", width: 193, height: 73, filled: true },
    },
    caption: { box: [82, 1840, 800, 48], font: 34 },
    progress: [45, 1914, 990, 6],
  },
};

/** What lies over the film: a platform's own buttons, the plain frame or nothing. */
export interface OverFilm {
  /** The channel's platforms that can be shown; without one there is the plain frame. */
  platforms: readonly Platform[];
  shown: Platform | "plain" | null;
  show: (what: Platform | "plain" | null) => void;
}

/** The choice is kept, also while a channel without that platform is open. */
export function useOverFilm(platforms: readonly Platform[]): OverFilm {
  const [plain, togglePlain] = useRemembered("safe-zones", false);
  const [kept, keep] = useKept("platform-buttons", "off");
  const known = platforms.filter((p) => SCREENS[p]);
  if (known.length === 0)
    return {
      platforms: known,
      shown: plain ? "plain" : null,
      show: togglePlain,
    };
  return {
    platforms: known,
    shown: known.find((p) => p === kept) ?? null,
    show: (what) => keep(what ?? "off"),
  };
}

const OFF = "off";
/** Off, then the channel's platforms, as a list or a row of buttons takes them. */
export const overFilmOptions = (over: OverFilm) => [
  [OFF, "Off"] as const,
  ...over.platforms.map((p) => [p, PLATFORM_LABELS[p]] as const),
];
export const chooseOverFilm = (over: OverFilm, option: string) =>
  over.show(over.platforms.find((p) => p === option) ?? null);

const NOTE =
  "Platform buttons: what the app covers on a tall phone, and the sides it cuts off";

/** The control among the buttons of the player, on a computer. */
export function OverFilmControl({ over }: { over: OverFilm }) {
  if (over.platforms.length === 0)
    return (
      <button
        type="button"
        className="btn ghost sm icon-only"
        aria-label="Safe zones"
        aria-pressed={over.shown !== null}
        title="Safe zones: what stays clear of the platforms' buttons"
        onClick={() => over.show(over.shown ? null : "plain")}
      >
        <Icon name="frame" size={14} />
      </button>
    );
  return (
    <span className={over.shown ? "over-pick on" : "over-pick"} title={NOTE}>
      <Icon name="frame" size={14} />
      <select
        aria-label="Platform buttons"
        value={over.shown ?? OFF}
        onChange={(e) => chooseOverFilm(over, e.target.value)}
      >
        {overFilmOptions(over).map(([option, label]) => (
          <option key={option} value={option}>
            {label}
          </option>
        ))}
      </select>
    </span>
  );
}

/** The video's own text there, from its newest publish pack (FR-PP-1). */
export function postLine(
  video: VideoDetail,
  platform: Platform,
): string | undefined {
  const [posts] = video.steps
    .filter((s) => s.kind === "publish_pack")
    .sort((a, b) => b.version - a.version)
    .flatMap((s) => PublishPackOutput.safeParse(s.output).data?.posts ?? []);
  const text =
    platform === "youtube_shorts"
      ? posts?.youtube_shorts?.title
      : platform === "facebook"
        ? posts?.facebook?.text
        : posts?.[platform]?.caption;
  return text?.split("\n", 1)[0];
}

const across = (px: number) => `${(px / 1080) * 100}%`;
const down = (px: number) => `${(px / 1920) * 100}%`;
const at = ([x, y, width, height]: Box): CSSProperties => ({
  left: across(x),
  top: down(y),
  width: across(width),
  height: down(height),
});
/** A length that is no part of a box, as text is: it follows the film's width. */
const px = (n: number) => `calc(${n} / 1080 * 100cqw)`;
const around = (x: number, y: number, width: number, height = width): Box => [
  x - width / 2,
  y - height / 2,
  width,
  height,
];

function Shape({
  box,
  kind,
  children,
}: {
  box: Box;
  kind: string;
  children?: ReactNode;
}) {
  return (
    <span className={kind} style={at(box)}>
      {children}
    </span>
  );
}

function PlatformButtons({
  platform,
  screen,
  account,
  caption,
}: {
  platform: Platform;
  screen: PlatformScreen;
  account: string;
  caption: string | undefined;
}) {
  const { cut, shade, phone, top, column, progress, bar } = screen;
  const { box, font, gaps, button } = screen.account;
  const [left, y, size] = box;
  const icon = (name: IconName, x: number, middle: number, of: number) => (
    <Shape key={middle + x} box={around(x, middle, of)} kind="sign">
      <Icon name={name} />
    </Shape>
  );
  return (
    <div className="platform-ui" data-platform={platform} aria-hidden="true">
      <Shape box={[0, 0, 1080, shade.top]} kind="shade" />
      <Shape
        box={[0, 1920 - shade.bottom, 1080, shade.bottom]}
        kind="shade low"
      />
      {phone.map((sign) => (
        <Shape key={sign[0]} box={sign} kind="solid" />
      ))}
      {top?.icons.map(([name, x]) => icon(name, x, top.y, top.size))}
      {column.icons.map(([name, middle]) =>
        icon(name, column.x, middle, column.size),
      )}
      {column.icons.map(
        ([name, , count]) =>
          count !== undefined && (
            <Shape
              key={name}
              box={around(
                column.x,
                count,
                column.count.width,
                column.count.height,
              )}
              kind="solid"
            />
          ),
      )}
      {column.picture && <Shape box={column.picture} kind="picture" />}
      <div
        className="account"
        style={{
          left: across(left),
          top: down(y),
          // Up to the column of buttons, as the caption.
          width: across(screen.caption.box[2]),
          height: down(size),
          fontSize: px(font),
        }}
      >
        <i style={{ width: px(size) }} />
        <b style={{ marginLeft: px(gaps[0]) }}>{account}</b>
        <span
          className={button.filled ? "filled" : undefined}
          style={{
            width: px(button.width),
            height: px(button.height),
            marginLeft: px(gaps[1]),
          }}
        >
          {button.label}
        </span>
      </div>
      {caption ? (
        <p
          style={{
            ...at(screen.caption.box),
            fontSize: px(screen.caption.font),
            lineHeight: px(screen.caption.box[3]),
          }}
        >
          {caption}
        </p>
      ) : (
        <Shape
          box={[
            screen.caption.box[0],
            screen.caption.box[1] + screen.caption.box[3] / 4,
            screen.caption.box[2],
            screen.caption.box[3] / 2,
          ]}
          kind="solid faint"
        />
      )}
      <Shape box={progress} kind="solid faint" />
      {bar && (
        <>
          <Shape box={bar.box} kind="bar" />
          {bar.icons.map((x) => (
            <Shape
              key={x}
              box={around(x, bar.box[1] + bar.box[3] / 2, bar.size)}
              kind="solid"
            />
          ))}
        </>
      )}
      <Shape box={[0, 0, cut, 1920]} kind="cut" />
      <Shape box={[1080 - cut, 0, cut, 1920]} kind="cut right" />
    </div>
  );
}

/** What the platforms' own buttons and texts cover (TRD §8). */
function SafeZones({ zone }: { zone: SafeZone }) {
  const inset = (["top", "right", "bottom", "left"] as const)
    .map((side) =>
      side === "top" || side === "bottom"
        ? down(zone[side])
        : across(zone[side]),
    )
    .join(" ");
  return (
    <div className="safe-zones" style={{ inset }}>
      <span>Safe on every platform</span>
    </div>
  );
}

/** Over the film and under the player's own controls; it never takes a tap. */
export function OverFilmLayer({
  shown,
  zone,
  account,
  video,
}: {
  shown: OverFilm["shown"];
  zone: SafeZone;
  account: string;
  video: VideoDetail;
}) {
  if (shown === null) return null;
  const screen = shown === "plain" ? undefined : SCREENS[shown];
  return (
    <div className="over-film">
      {shown === "plain" || !screen ? (
        <SafeZones zone={zone} />
      ) : (
        <PlatformButtons
          platform={shown}
          screen={screen}
          account={account}
          caption={postLine(video, shown)}
        />
      )}
    </div>
  );
}
