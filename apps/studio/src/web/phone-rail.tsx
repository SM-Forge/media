import type { ReactNode } from "react";
import { Icon } from "./icons.js";
import { usePhone } from "./phone.js";

/**
 * The list beside a page of the lab: the voices, or the channels of the
 * avatars. On a phone it is one row above the page, which a tap opens.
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
