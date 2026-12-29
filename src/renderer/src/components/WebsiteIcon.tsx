import { useState } from "react";
import { Icon } from "./Icon";

/** Keyed by the URL so a new page's icon can recover from an earlier failure. */
export function WebsiteIcon({
  src,
  candidates = [],
}: {
  src?: string;
  candidates?: string[];
}) {
  const [failed, setFailed] = useState<string[]>([]);
  const current = [src, ...candidates].find(
    (url): url is string => !!url && !failed.includes(url),
  );
  return current ? (
    <img
      className="website-icon"
      src={current}
      width={16}
      height={16}
      alt=""
      referrerPolicy="no-referrer"
      draggable={false}
      onError={() => setFailed((values) => [...values, current])}
    />
  ) : (
    <Icon name="globe" size={16} />
  );
}
