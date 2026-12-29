/** Fixed, read-only DOM inspection; never evaluates provider-supplied scripts. */
export function extractPageStructure() {
  const nodes: {
    tag: string;
    role: string;
    label: string;
    selector: string;
    href?: string;
    disabled: boolean;
  }[] = [];
  const blocked =
    'script,style,noscript,template,[hidden],[aria-hidden="true"],input,textarea,select,[contenteditable]';
  for (const element of Array.from(
    document.querySelectorAll(
      "a,button,input,textarea,select,label,h1,h2,h3,h4,main,article,nav,[role]",
    ),
  ).slice(0, 3000)) {
    if (nodes.length >= 200) break;
    if (
      element.closest('[hidden],[aria-hidden="true"],script,style,template,[contenteditable]') ||
      !element.getClientRects().length ||
      getComputedStyle(element).visibility === "hidden"
    )
      continue;
    const tag = element.tagName.toLowerCase();
    if (
      tag === "input" &&
      ["password", "hidden"].includes((element as HTMLInputElement).type)
    )
      continue;
    const clone = element.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(blocked).forEach((n) => n.remove());
    const label = (
      element.getAttribute("aria-label") ||
      ((element as HTMLInputElement).labels
        ? Array.from((element as HTMLInputElement).labels ?? [])
            .map((l) => l.textContent)
            .join(" ")
        : "") ||
      (element.matches(blocked) ? "" : clone.textContent) ||
      ""
    )
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 180);
    const parts: string[] = [];
    let current: Element | null = element;
    for (
      let depth = 0;
      current && depth < 10;
      depth++, current = current.parentElement
    ) {
      const siblings: Element[] = current.parentElement
        ? Array.from(current.parentElement.children).filter(
            (n) => n.tagName === current!.tagName,
          )
        : [];
      parts.unshift(
        current.tagName.toLowerCase() +
          (siblings.length > 1
            ? ":nth-of-type(" + (siblings.indexOf(current) + 1) + ")"
            : ""),
      );
    }
    let href: string | undefined;
    if (tag === "a")
      try {
        const u = new URL(element.getAttribute("href") || "", location.href);
        if (
          ["http:", "https:"].includes(u.protocol) &&
          !u.username &&
          !u.password
        ) {
          u.search = "";
          u.hash = "";
          href = u.href.slice(0, 1500);
        }
      } catch {
        /* Ignore malformed links. */
      }
    nodes.push({
      tag,
      role: (element.getAttribute("role") || "").slice(0, 60),
      label,
      selector: parts.join(" > "),
      ...(href ? { href } : {}),
      disabled: element.matches(':disabled,[aria-disabled="true"]'),
    });
  }
  return {
    nodes,
    truncated: nodes.length === 200,
    note: "Read-only page structure. Form values, hidden content, link queries and fragments are omitted. Selectors describe this navigation only.",
  };
}
export const pageStructureScript = `(${extractPageStructure.toString()})()`;
