import { t } from "../../../shared/i18n";

export function errorMessage(error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  return t(
    text
      .replace(
        /^(?:Error: )?Error invoking remote method '[^']+': (?:Error: )?/,
        "",
      )
      .replace(/^Error: /, ""),
  );
}
