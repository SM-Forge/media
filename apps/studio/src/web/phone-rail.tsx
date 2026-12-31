import type { ReactNode } from "react";
import { Icon } from "./icons.js";
import { useFolds, usePhone } from "./phone.js";

/**
 * The list beside a page of the lab: the voices, or the channels of the
 * avatars. On a phone it is one row above the page, which a tap opens; on a
 * tablet it is in a panel, which has the title (side-panels.tsx).
 */
export function Rail({
  label,
  title,
  about,
  children,
}: {
  /** What a screen reader calls the list. */
  label: string;
  title: string;
  about: string;
  children: ReactNode;
}) {
  const phone = usePhone();
  const folds = useFolds();
  if (phone)
    return (
      <details className="rail" aria-label={label}>
        <summary className="rail-head">
          <h1>{title}</h1>
          <Icon name="chevronDown" />
        </summary>
        <p className="hint">{about}</p>
        {children}
      </details>
    );
  if (folds)
    return (
      <div className="rail">
        <p className="rail-about">{about}</p>
        {children}
      </div>
    );
  return (
    <aside className="rail" aria-label={label}>
      <div className="rail-head">
        <h1>{title}</h1>
        <p>{about}</p>
      </div>
      {children}
    </aside>
  );
}
