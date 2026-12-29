import { t as uiText, locale } from "../../../shared/i18n";
import { useId, useMemo, useState } from "react";
import catalog from "../assets/material/catalog.json";
import { Icon } from "./Icon";
import "../design/workspace-icons.css";

const common = [
  "home",
  "work",
  "folder",
  "star",
  "favorite",
  "code",
  "palette",
  "school",
  "flight",
  "fitness_center",
];
const icons = Object.entries(catalog);
// Keep upstream Material identifiers stable; German searches can use familiar terms.
const searchAliases: Record<string, string> = {
  haus: "home",
  zuhause: "home",
  arbeit: "work",
  büro: "work",
  ordner: "folder",
  stern: "star",
  herz: "favorite",
  farbe: "palette",
  schule: "school",
  lernen: "school",
  reise: "flight",
  flug: "flight",
  musik: "music",
  kamera: "camera",
  foto: "photo",
  bild: "image",
  notiz: "note",
  kalender: "calendar",
  aufgabe: "task",
  karte: "map",
  welt: "public",
  standort: "location",
  zeit: "schedule",
  einstellungen: "settings",
  schlüssel: "key",
  schloss: "lock",
  schutz: "security",
};
const label = (name: string) => name.replaceAll("_", " ");
export function WorkspaceIconPicker({
  value,
  onChange,
}: {
  value: string;
  onChange(value: string): void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const results = useMemo(() => {
    const words = query
      .toLowerCase()
      .trim()
      .split(/[\s_]+/)
      .map((word) => searchAliases[word] ?? word);
    return icons.filter(([name]) => words.every((word) => name.includes(word)));
  }, [query]);
  const choose = (name: string, code: string) => (
    <button
      key={name}
      type="button"
      title={label(name)}
      aria-label={uiText("{0} icon", label(name))}
      aria-pressed={value === `material:${code}`}
      onClick={() => onChange(`material:${code}`)}
    >
      <Icon name={`material:${code}`} size={22} />
    </button>
  );
  return (
    <div className="workspace-icon-picker">
      <div
        className="workspace-common-icons"
        role="group"
        aria-label={uiText("Common project icons")}
      >
        {common.map((name) =>
          choose(name, catalog[name as keyof typeof catalog]),
        )}
      </div>
      <details>
        <summary>{uiText("Browse all Material icons")}</summary>
        <label htmlFor={id}>{uiText("Search icons")}</label>
        <input
          id={id}
          type="search"
          value={query}
          placeholder={uiText("Travel, work, music…")}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(0);
          }}
        />
        <p className="caption" role="status">
          {results.length.toLocaleString(locale())}
          {" " + uiText("icons · available offline")}
        </p>
        <div
          className="workspace-icon-grid"
          role="group"
          aria-label={uiText("Material icons")}
        >
          {results
            .slice(page * 80, (page + 1) * 80)
            .map(([name, code]) => choose(name, code))}
        </div>
        {!results.length && (
          <p>{uiText("No icons match. Try another name.")}</p>
        )}
        <div className="workspace-icon-pages">
          <button
            type="button"
            disabled={!page}
            onClick={() => setPage(page - 1)}
          >
            {uiText("Previous")}
          </button>
          <span>
            {page + 1} / {Math.max(1, Math.ceil(results.length / 80))}
          </span>
          <button
            type="button"
            disabled={(page + 1) * 80 >= results.length}
            onClick={() => setPage(page + 1)}
          >
            {uiText("Next")}
          </button>
        </div>
      </details>
    </div>
  );
}
