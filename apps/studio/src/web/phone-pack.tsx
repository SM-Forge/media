import {
  type PublishPackOutput,
  type Step,
  type VideoDetail,
} from "@media/schema";
import type { MouseEvent, ReactNode } from "react";
import { useWhoPosts, whoPosts } from "./channel-accounts.js";
import { Problems } from "./channel-form.js";
import { Icon, type IconName } from "./icons.js";
import { PackThumbnail } from "./pack-thumbnail.js";
import { OldZip, PlatformTexts } from "./platform-texts.js";
import { PackGone, type usePackUrls } from "./publish-pack.js";
import { chosenOf } from "./thumbnail-video.js";

// The publish pack on a phone (PRD FR-UI-12): the files, then what
// each platform gets (platform-texts.tsx). How it looks: phone/pack-storyboard.css.

type Urls = ReturnType<typeof usePackUrls>;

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

export function PhonePack({
  video,
  step,
  pack,
  urls,
}: {
  video: VideoDetail;
  step: Step;
  pack: PublishPackOutput;
  urls: Urls;
}) {
  const chosen = chosenOf(video) !== undefined;
  const who = useWhoPosts(video, pack);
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
            {urls.data?.mp4 !== null && who && (
              <p className="muted">{whoPosts(who)}, with the texts below.</p>
            )}
          </div>
        </section>
      )}
      {chosen && <PackThumbnail video={video} pack={pack} urls={urls} />}
      <PlatformTexts video={video} step={step} pack={pack} />
      {pack.ctaKeyword && (
        <p>
          People comment <strong>{pack.ctaKeyword}</strong> to get what the
          video offers.
        </p>
      )}
      <Download urls={urls} file="zip" icon="package">
        Download the pack
      </Download>
      {urls.data?.zip && <OldZip video={video} step={step} pack={pack} />}
      {urls.data?.zip && (
        <p className="muted">
          The pack is a zip with the {chosen ? "thumbnail" : "cover"}, the texts
          and the hashtags; the film is on its own.
        </p>
      )}
    </div>
  );
}
