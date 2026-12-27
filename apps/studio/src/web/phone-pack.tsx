import {
  PLATFORM_LABELS,
  postTexts,
  type Platform,
  type PublishPackOutput,
  type VideoDetail,
} from "@media/schema";
import type { MouseEvent, ReactNode } from "react";
import { Problems } from "./channel-form.js";
import { useCopy } from "./copy.js";
import { Icon, type IconName } from "./icons.js";
import { PackThumbnail } from "./pack-thumbnail.js";
import { PackGone, type usePackUrls } from "./publish-pack.js";
import { chosenOf } from "./thumbnail-video.js";

// The publish pack on a phone (PRD FR-UI-12): the files, then a card per
// platform with its texts. How it looks: phone/pack-storyboard.css.

type Urls = ReturnType<typeof usePackUrls>;

const PLATFORM_ICONS: Record<Platform, IconName> = {
  instagram: "instagram",
  facebook: "facebook",
  tiktok: "tiktok",
  youtube_shorts: "youtube",
};
/** Links live 15 min (TRD §9). */
const TOO_OLD_MS = 13 * 60_000;

type Files = Urls["data"];
type FileName = "mp4" | "coverFile" | "png" | "zip";
const fileOf = (files: Files, file: FileName) =>
  file === "png" ? files?.thumbnail?.png : files?.[file];

/**
 * The link says "save me under this name", so the Studio stays where it is. A
 * phone that slept still has its old links, and the storage's error page would
 * open in place of the Studio: then a new one is asked for first.
 */
export function Download({
  urls,
  file,
  className = "btn",
  icon = "download",
  children,
}: {
  urls: Urls;
  file: FileName;
  className?: string;
  icon?: IconName;
  children: ReactNode;
}) {
  const href = fileOf(urls.data, file);
  if (!href) return null;
  const fresh = (e: MouseEvent) => {
    if (Date.now() - urls.updatedAt < TOO_OLD_MS) return;
    e.preventDefault();
    void urls.refetch().then(({ data, isSuccess }) => {
      const url = fileOf(data, file);
      if (isSuccess && url) window.location.assign(url);
    });
  };
  return (
    <a className={className} href={href} onClick={fresh}>
      <Icon name={icon} size={17} />
      {children}
    </a>
  );
}

function PlatformText({
  platform,
  field,
  text,
  limit,
}: {
  platform: Platform;
  field: string;
  text: string;
  limit: number;
}) {
  const { copied, failed, copy } = useCopy(text);
  const name = `${PLATFORM_LABELS[platform]} ${field}`;
  return (
    <div className="pack-text">
      <header>
        <h4>{field}</h4>
        <span className="mono muted">
          {text.length} / {limit}
        </span>
      </header>
      <p aria-label={name}>{text}</p>
      {failed && (
        <p role="alert" className="error">
          The phone did not allow the copy. Press and hold the text to copy it.
        </p>
      )}
      <button
        type="button"
        className={copied ? "btn copied" : "btn"}
        aria-label={copied ? `Copied: the ${name}` : `Copy the ${name}`}
        onClick={copy}
      >
        <Icon name={copied ? "check" : "copy"} size={17} />
        {copied ? "Copied" : `Copy the ${field}`}
      </button>
    </div>
  );
}

export function PhonePack({
  video,
  pack,
  urls,
}: {
  video: VideoDetail;
  pack: PublishPackOutput;
  urls: Urls;
}) {
  const texts = postTexts(pack.posts, pack.hashtags);
  const chosen = chosenOf(video) !== undefined;
  const platforms = [...new Set(texts.map((t) => t.platform))];
  return (
    <div className="phone-pack">
      <Problems error={urls.error} />
      {urls.sample ? (
        <p className="muted">
          A sample has no files: in your own videos you download the film, the
          cover and the pack here.
        </p>
      ) : (
        <section
          className={chosen ? "pack-files alone" : "pack-files"}
          aria-label="The files"
        >
          {!chosen && urls.data?.cover !== null && (
            <div className="pack-cover">
              {urls.data && <img src={urls.data.cover} alt="Cover" />}
            </div>
          )}
          <div>
            <Download urls={urls} file="mp4" className="btn primary">
              Download the film
            </Download>
            {!chosen && (
              <Download urls={urls} file="coverFile">
                Download the cover
              </Download>
            )}
            <PackGone urls={urls.data} />
            {urls.data?.mp4 !== null && (
              <p className="muted">
                You post it yourself, with the texts below.
              </p>
            )}
          </div>
        </section>
      )}
      {chosen && <PackThumbnail video={video} pack={pack} urls={urls} />}
      {platforms.map((platform) => (
        <section key={platform} className="card pack-platform">
          <div className="card-head">
            <Icon name={PLATFORM_ICONS[platform]} size={19} />
            <h2>{PLATFORM_LABELS[platform]}</h2>
            {/* Seen once every text of the card is copied. */}
            <span className="pack-done">
              <Icon name="check" size={15} />
              Copied
            </span>
          </div>
          {texts
            .filter((t) => t.platform === platform)
            .map(({ field, limit, file }) => (
              <PlatformText
                key={file.path}
                platform={platform}
                field={field}
                text={file.text}
                limit={limit}
              />
            ))}
        </section>
      ))}
      {pack.ctaKeyword && (
        <p>
          People comment <strong>{pack.ctaKeyword}</strong> to get what the
          video offers.
        </p>
      )}
      <Download urls={urls} file="zip" icon="package">
        Download the pack
      </Download>
      {urls.data?.zip && (
        <p className="muted">
          The pack is a zip with the {chosen ? "thumbnail" : "cover"}, the texts
          and the hashtags; the film is on its own.
        </p>
      )}
    </div>
  );
}
