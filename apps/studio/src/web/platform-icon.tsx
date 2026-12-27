import { PLATFORM_LABELS, type Platform } from "@media/schema";
import { Icon, type IconName } from "./icons.js";

const icons: Record<Platform, IconName> = {
  instagram: "instagram",
  facebook: "facebook",
  youtube_shorts: "youtube",
  tiktok: "tiktok",
};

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
