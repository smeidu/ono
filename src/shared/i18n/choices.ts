import { t } from ".";

/** Display labels may change language; authorization decisions keep stable values. */
export function translatedChoices(
  values: readonly string[],
  translate?: readonly boolean[],
) {
  return values.map((value, index) => ({
    value,
    label: translate?.[index] === false ? value : t(value),
  }));
}
