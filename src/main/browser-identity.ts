/** Keep Chromium's platform/engine identity, without Electron's app products. */
export function chromeUserAgent(userAgent: string, appName: string) {
  // Electron removes spaces from the application name in its product token.
  const appProduct = `${appName.replaceAll(" ", "")}/`;
  return userAgent
    .split(" ")
    .filter(
      (part) => !part.startsWith(appProduct) && !part.startsWith("Electron/"),
    )
    .join(" ");
}
