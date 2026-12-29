import type { ComponentProps } from "react";

/** Icon actions always have visible help and an accessible name. */
export function IconButton({
  title,
  "aria-label": label,
  ...props
}: ComponentProps<"button"> & { title: string }) {
  return <button {...props} aria-label={label ?? title} data-tooltip={title} />;
}
