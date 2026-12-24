import type { Visual, VisualKind, VisualLeftOut } from "@media/schema";
import type { ReactNode } from "react";
import { useAssetUrl } from "./assets.js";
import { Icon } from "./icons.js";

// Real things a video can show, as the research collected them (PRD FR-RS-2).

const KIND_LABELS: Record<VisualKind, string> = {
  page: "Page",
  image: "Image",
  video: "Clip",
  logo: "Logo",
};

const part = (n: number) => `${(n * 100).toFixed(2)}%`;

function Picture({ visual }: { visual: Visual }) {
  const { data, error, renew } = useAssetUrl(visual.assetId);
  if (error) return <p className="muted">This file is not stored any more.</p>;
  if (!data) return null;
  if (visual.kind === "video")
    return (
      <video
        src={data}
        aria-label={visual.shows}
        controls
        muted
        playsInline
        preload="metadata"
        onError={renew}
      />
    );
  return (
    // As tall as the picture: the marks are parts of its size.
    <span className="shot">
      <img src={data} alt={visual.shows} onError={renew} />
      {visual.highlights?.map((box, i) => (
        <span
          key={i}
          className="shot-mark"
          style={{
            left: part(box.x),
            top: part(box.y),
            width: part(box.width),
            height: part(box.height),
          }}
        />
      ))}
    </span>
  );
}

function Terms({ visual }: { visual: Visual }) {
  const { licence, licenceUrl, credit, source } = visual;
  return (
    <>
      <p className="muted">
        {licenceUrl ? (
          <a href={licenceUrl} target="_blank" rel="noreferrer">
            {licence}
          </a>
        ) : (
          licence
        )}
        {/* A page's credit is its site, named just below. */}
        {credit && visual.kind !== "page" && ` · ${credit}`}
      </p>
      <a className="source" href={source} target="_blank" rel="noreferrer">
        <Icon name="link" size={12} />
        {new URL(source).hostname.replace(/^www\./, "")}
      </a>
    </>
  );
}

export function VisualGrid({
  visuals,
  action,
}: {
  visuals: readonly Visual[];
  /** What can be done with one, while the brief is edited. */
  action?: (visual: Visual, at: number) => ReactNode;
}) {
  return (
    <ul className="visuals">
      {visuals.map((v, i) => (
        <li key={v.assetId} className={`visual visual-${v.kind}`}>
          <div className="visual-frame">
            <Picture visual={v} />
          </div>
          <p>
            <span className="muted">{KIND_LABELS[v.kind]}</span> {v.shows}
          </p>
          {v.quote && <blockquote>{v.quote}</blockquote>}
          <Terms visual={v} />
          {action?.(v, i)}
        </li>
      ))}
    </ul>
  );
}

export function LeftOut({ items }: { items: readonly VisualLeftOut[] }) {
  if (items.length === 0) return null;
  return (
    <details className="left-out">
      <summary>{items.length} left out</summary>
      <ul>
        {items.map((item, i) => (
          <li key={i}>
            {KIND_LABELS[item.kind]}, {item.shows}: {item.why}
          </li>
        ))}
      </ul>
    </details>
  );
}
