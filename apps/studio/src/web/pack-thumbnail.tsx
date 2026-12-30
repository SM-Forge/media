import { useChannelAccounts } from "./channel-accounts.js";
import { PlatformIcon } from "./platform-icon.js";
import {
  PLATFORM_LABELS,
  type Platform,
  type PublishPackOutput,
  type VideoDetail,
} from "@media/schema";
import { Link } from "@tanstack/react-router";
import { Icon } from "./icons.js";
import { Download } from "./phone-pack.js";
import type { usePackUrls } from "./publish-pack.js";
import { useThumbnailOpen } from "./thumbnail-open.js";

// The chosen thumbnail in the publish pack (V12-102, FR-PP-1), instead of the
// cover of a video without the step.

const USES: Record<Platform, string> = {
  instagram: "Takes the JPEG. The words are inside every cut.",
  facebook: "Takes the JPEG as the cover of the reel.",
  youtube_shorts: "Shows the whole picture.",
  tiktok: "Add it by hand when you post.",
};

export function PackThumbnail({
  video,
  pack,
  urls,
}: {
  video: VideoDetail;
  pack: PublishPackOutput;
  urls: ReturnType<typeof usePackUrls>;
}) {
  const accounts = useChannelAccounts(video.channelId, !!pack.posts.tiktok);
  const platforms = (Object.keys(USES) as Platform[]).filter(
    (p) => pack.posts[p],
  );
  const { open } = useThumbnailOpen(video, urls.sample);
  return (
    <section className="card pack-thumbnail">
      <div className="card-head">
        <h2>Thumbnail</h2>
        <div className="actions">
          <Link
            className="btn sm"
            to="/videos/$videoId"
            params={{ videoId: video.id }}
            search={{ step: "thumbnail" }}
          >
            {open ? "Change it" : "See the options"}
          </Link>
        </div>
      </div>
      <div className="card-body">
        {urls.data?.cover && <img src={urls.data.cover} alt="Thumbnail" />}
        <div>
          <dl>
            {platforms.map((p) => (
              <div key={p}>
                <dt>
                  <PlatformIcon platform={p} decorative />
                  {PLATFORM_LABELS[p]}
                </dt>
                <dd>
                  {p === "tiktok" &&
                  accounts?.accounts.some((a) => a.platform === p)
                    ? "Uses a frame from the video."
                    : USES[p]}
                </dd>
              </div>
            ))}
          </dl>
          <div className="actions">
            <Download urls={urls} file="coverFile" className="btn primary">
              Download JPEG
            </Download>
            <Download urls={urls} file="png">
              Download PNG
            </Download>
          </div>
          {urls.data?.thumbnail && !urls.data.thumbnail.png && (
            <p className="muted">
              <Icon name="info" size={13} /> The PNG is not stored any more.
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
