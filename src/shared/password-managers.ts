import { t as uiText } from "./i18n";
export type PasswordManagerAction = "apple-app" | "apple-help" | "google-web";

/** Fixed destinations only. Never accept a URL or executable from a website. */
export const PASSWORD_MANAGER_DESTINATIONS = {
  "apple-app": "/System/Applications/Passwords.app",
  "apple-help":
    "https://support.apple.com/guide/passwords/get-extensions-mchlf7ac261e/mac",
  "google-web": "https://passwords.google.com/",
} as const;

export function passwordManagerDestination(action: unknown) {
  if (
    typeof action !== "string" ||
    !Object.hasOwn(PASSWORD_MANAGER_DESTINATIONS, action)
  )
    throw Error(uiText("Unknown password manager action"));
  return PASSWORD_MANAGER_DESTINATIONS[action as PasswordManagerAction];
}
