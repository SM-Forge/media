import {
  FinalOutput,
  postTexts,
  PublishPackOutput,
  type Step,
  type VideoDetail,
} from "@media/schema";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useApi } from "./api.js";
import { PLATFORM_LABELS, Problems } from "./channel-form.js";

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

function PostText({
  label,
  text,
  limit,
}: {
  label: string;
  text: string;
  limit: number;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="post">
      <h4>
        {label}{" "}
        <span className="muted">
          {text.length} / {limit}
        </span>
      </h4>
      <pre aria-label={label}>{text}</pre>
      <button
        type="button"
        className="btn"
        onClick={() =>
          void navigator.clipboard.writeText(text).then(() => setCopied(true))
        }
      >
        {copied ? "Copied" : `Copy the ${label}`}
      </button>
    </div>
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
  const api = useApi();
  const pack = PublishPackOutput.safeParse(step.output).data;
  const final = finalOf(video);
  const urls = useQuery({
    queryKey: ["publish-pack-urls", step.id, final?.videoAssetId],
    queryFn: async () => ({
      cover: await api.assetUrl(pack!.coverAssetId),
      zip: await api.assetUrl(
        pack!.zipAssetId,
        downloadName(video.title, "publish-pack.zip"),
      ),
      mp4: final
        ? await api.assetUrl(
            final.videoAssetId,
            downloadName(video.title, "final.mp4"),
          )
        : null,
    }),
    enabled: pack !== undefined,
    // Presigned URLs live 15 min (TRD §9).
    staleTime: 5 * 60_000,
  });
  if (!pack) return null;
  return (
    <>
      <h3>Publish pack</h3>
      {urls.data && (
        <>
          <img className="cover" src={urls.data.cover} alt="Cover" />
          <p className="downloads">
            {urls.data.mp4 && <a href={urls.data.mp4}>Download the MP4</a>}
            <a href={urls.data.zip}>
              Download the pack (zip: cover, texts, hashtags, CTA)
            </a>
          </p>
        </>
      )}
      <Problems error={urls.error} />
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
      <p>
        Hashtags: {pack.hashtags.join(" ")} · CTA keyword:{" "}
        <strong>{pack.ctaKeyword}</strong>
      </p>
    </>
  );
}
