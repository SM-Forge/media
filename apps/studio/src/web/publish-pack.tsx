import {
  FinalOutput,
  PLATFORM_LABELS,
  postTexts,
  PublishPackOutput,
  type Step,
  type VideoDetail,
} from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useApi } from "./api.js";
import { Problems } from "./channel-form.js";
import { useCopy } from "./copy.js";
import { Icon } from "./icons.js";
import { usePhone } from "./phone.js";
import { PhonePack } from "./phone-pack.js";
import { useIsSample } from "./sample.js";

/** A file name from the video's title: ASCII letters, digits and dashes. */
export function downloadName(title: string, suffix: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 60)
    .replace(/^-+|-+$/g, "");
  return `${slug || "video"}-${suffix}`;
}

/** The approved final step's output: the MP4 the pack goes with. */
function finalOf(video: VideoDetail) {
  const approved = video.steps
    .filter((s) => s.kind === "final" && s.status === "approved")
    .sort((a, b) => b.version - a.version)[0];
  return FinalOutput.safeParse(approved?.output).data;
}

/** The approved pack of a finished video. */
export function packOf(
  video: VideoDetail,
): { step: Step; output: PublishPackOutput } | undefined {
  const step = video.steps
    .filter((s) => s.kind === "publish_pack" && s.status === "approved")
    .sort((a, b) => b.version - a.version)[0];
  const output = PublishPackOutput.safeParse(step?.output).data;
  return step && output && { step, output };
}

/** Where the files of a pack download from, under names that say what they are. */
export function usePackUrls(
  video: VideoDetail | undefined,
  pack: { step: Step; output: PublishPackOutput } | undefined,
) {
  const api = useApi();
  const final = video && finalOf(video);
  const sample = useIsSample(video?.channelId);
  const urls = useQuery({
    queryKey: ["publish-pack-urls", pack?.step.id, final?.videoAssetId],
    queryFn: async () => {
      const { coverAssetId, zipAssetId } = pack!.output;
      const { title } = video!;
      return {
        cover: await api.assetUrl(coverAssetId),
        coverFile: await api.assetUrl(
          coverAssetId,
          downloadName(title, "cover.png"),
        ),
        zip: await api.assetUrl(
          zipAssetId,
          downloadName(title, "publish-pack.zip"),
        ),
        mp4: final
          ? await api.assetUrl(
              final.videoAssetId,
              downloadName(title, "final.mp4"),
            )
          : null,
      };
    },
    enabled: pack !== undefined && !sample,
    // Presigned URLs live 15 min (TRD §9).
    staleTime: 5 * 60_000,
    refetchInterval: 10 * 60_000,
  });
  return {
    data: urls.data,
    error: urls.error,
    updatedAt: urls.dataUpdatedAt,
    refetch: urls.refetch,
    sample,
  };
}

function PostText({
  label,
  text,
  limit,
}: {
  label: string;
  text: string;
  limit: number;
}) {
  const { copied, failed, copy } = useCopy(text);
  return (
    <section className="post">
      <header>
        <h4>{label}</h4>
        <span className="mono muted">
          {text.length} / {limit}
        </span>
        <button
          type="button"
          className="btn sm"
          aria-label={`Copy the ${label}`}
          onClick={copy}
        >
          <Icon name={copied ? "check" : "copy"} size={12} />
          {copied ? "Copied" : failed ? "Not copied" : "Copy"}
        </button>
      </header>
      <pre aria-label={label}>{text}</pre>
    </section>
  );
}

/**
 * PRD FR-PP-1: the two downloads (the MP4 on its own, the zip without it),
 * the cover and each platform's paste-ready text, at the gate and once the
 * video is done.
 */
export function PublishPack({
  video,
  step,
}: {
  video: VideoDetail;
  step: Step;
}) {
  const pack = PublishPackOutput.safeParse(step.output).data;
  const urls = usePackUrls(video, pack && { step, output: pack });
  const phone = usePhone();
  if (!pack) return null;
  // Another version has other texts: none of them is copied yet.
  if (phone) return <PhonePack key={step.id} pack={pack} urls={urls} />;
  return (
    <div className="pack">
      <div className="still">
        {urls.data && (
          <img className="cover" src={urls.data.cover} alt="Cover" />
        )}
      </div>
      <div>
        <section className="sub">
          <h3>The files</h3>
          <Problems error={urls.error} />
          {urls.sample && (
            <p className="muted">
              A sample has no files: in your own videos you download the MP4 and
              the pack here.
            </p>
          )}
          {urls.data && (
            <p className="downloads">
              {urls.data.mp4 && (
                <a className="btn" href={urls.data.mp4}>
                  <Icon name="film" size={13} />
                  Download the MP4
                </a>
              )}
              <a className="btn" href={urls.data.zip}>
                <Icon name="package" size={13} />
                Download the pack
              </a>
            </p>
          )}
          <p className="muted">
            You post it yourself
            {video.status === "done" && (
              <>
                {" "}
                (
                <Link to="/calendar" search={{ video: video.id }}>
                  plan it in the calendar
                </Link>
                )
              </>
            )}
            . The pack is a zip with the cover, the texts and the hashtags; the
            MP4 is on its own.
          </p>
        </section>
        <section className="sub">
          <h3>Texts to paste</h3>
          {postTexts(pack.posts, pack.hashtags).map(
            ({ platform, field, limit, file }) => (
              <PostText
                key={file.path}
                label={`${PLATFORM_LABELS[platform]} ${field}`}
                text={file.text}
                limit={limit}
              />
            ),
          )}
        </section>
        <section className="sub">
          <h3>{pack.ctaKeyword ? "Hashtags and keyword" : "Hashtags"}</h3>
          <ul className="checks">
            {pack.hashtags.map((h) => (
              <li key={h} className="chip">
                {h}
              </li>
            ))}
          </ul>
          {pack.ctaKeyword && (
            <p>
              People comment <strong>{pack.ctaKeyword}</strong> to get what the
              video offers.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
