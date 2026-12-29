/** Runs as a fixed script in the guest. No page text becomes executable code. */
export function extractPage() {
  const root =
    document.querySelector("main") ??
    document.querySelector('[role="main"]') ??
    document.querySelector("article") ??
    document.body;
  const visible = (image: HTMLImageElement) =>
    !image.closest(
      'nav, [role="navigation"], [hidden], [aria-hidden="true"]',
    ) &&
    image.getClientRects().length > 0 &&
    getComputedStyle(image).visibility !== "hidden";
  const address = (value: string | null) => {
    if (!value) return null;
    try {
      const u = new URL(value, document.baseURI);
      return ["https:", "http:"].includes(u.protocol) &&
        !u.username &&
        !u.password &&
        !/\.svg$/i.test(u.pathname)
        ? u.href
        : null;
    } catch {
      return null;
    }
  };
  // Semantic article content gets the budget before navigation, related cards
  // or footer images. A below-the-fold lazy image can still be a valid source.
  const primary = Array.from(root?.querySelectorAll("img") ?? []).slice(0, 512);
  const secondary = Array.from(document.images).slice(0, 512);
  const seen = new Set<string>();
  const images: { url: string; alt: string; width: number; height: number }[] =
    [];
  for (const image of [...primary, ...secondary]) {
    if (!visible(image)) continue;
    const loaded = image.naturalWidth > 2 && image.naturalHeight > 2;
    const lazy =
      address(image.getAttribute("data-src")) ??
      address(image.getAttribute("data-lazy-src"));
    const url =
      (loaded ? address(image.currentSrc) : lazy) ??
      address(image.currentSrc) ??
      address(image.src);
    if (!url || seen.has(url)) continue;
    const box = image.getBoundingClientRect();
    const width = loaded
      ? image.naturalWidth
      : Number(image.getAttribute("width")) || image.width || box.width;
    const height = loaded
      ? image.naturalHeight
      : Number(image.getAttribute("height")) || image.height || box.height;
    if (width < 16 || height < 16) continue;
    const caption =
      image.closest("figure")?.querySelector("figcaption")?.textContent ?? "";
    images.push({
      url,
      alt: (image.alt || caption).trim().slice(0, 300),
      width: Math.round(width),
      height: Math.round(height),
    });
    seen.add(url);
    if (images.length === 32) break;
  }
  return {
    title: document.title,
    url: location.href,
    text: ((root as HTMLElement | null)?.innerText ?? "").slice(0, 6000),
    images,
  };
}

export const pageExtractor = `(${extractPage.toString()})()`;
