import { PLATFORM_LABELS, type Platform } from "@media/schema";
import { Icon, type IconName } from "./icons.js";

const icons: Record<Platform, IconName> = {
  instagram: "instagram",
  facebook: "facebook",
  youtube_shorts: "youtube",
  tiktok: "tiktok",
};

/** The icon with its name beside it, 6 px apart and never on lines of their own (L12). */
export function PlatformName({
  platform,
  size,
}: {
  platform: Platform;
  size?: number;
}) {
  return (
    <span className="platform-name">
      <PlatformIcon platform={platform} decorative {...(size && { size })} />
      {PLATFORM_LABELS[platform]}
    </span>
  );
}

/** With adjacent text, let it supply the name only once. */
export function PlatformIcon({
  platform,
  size = 15,
  decorative = false,
}: {
  platform: Platform;
  size?: number;
  decorative?: boolean;
}) {
  const icon = <Icon name={icons[platform]} size={size} />;
  if (decorative) return icon;
  const name = PLATFORM_LABELS[platform];
  return (
    <span role="img" aria-label={name} title={name} className="platform-icon">
      {icon}
    </span>
  );
}
