import { useAssetUrl } from "./assets.js";

export function ChannelPicture({
  id,
  name,
}: {
  id: string | null | undefined;
  name: string;
}) {
  const url = useAssetUrl(id ?? undefined);
  return url.data ? (
    <img
      className="channel-picture"
      alt=""
      src={url.data}
      onError={url.renew}
    />
  ) : (
    <>{name.slice(0, 1)}</>
  );
}
