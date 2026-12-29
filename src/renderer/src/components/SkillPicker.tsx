import { t as uiText } from "../../../shared/i18n";
import { useEffect, useLayoutEffect, useRef, useState, useId } from "react";
import { Icon } from "./Icon";
import { useOS } from "../os/store";
import type { Skill, LibrarySnapshot } from "../../../shared/agent-library";
export function SkillPicker({
  workspaceId,
  selected,
  onChange,
}: {
  workspaceId: string;
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const picker = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [position, setPosition] = useState({ left: 0, top: 0 });
  const close = () => menu.current?.hidePopover();
  const [open, setOpen] = useState(false),
    [skills, setSkills] = useState<Skill[]>([]),
    [error, setError] = useState("");
  useLayoutEffect(() => {
    if (!open || !picker.current || !menu.current) return;
    const rect = picker.current.getBoundingClientRect();
    setPosition({
      left: Math.max(
        8,
        Math.min(rect.left, innerWidth - menu.current.offsetWidth - 8),
      ),
      top: Math.max(8, rect.top - menu.current.offsetHeight - 6),
    });
  }, [open, skills, error]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setError("");
    window.pagi
      .intelligence({
        action: "library",
        workspaceId,
        payload: { op: "snapshot" },
      })
      .then((data: LibrarySnapshot) => {
        if (live)
          setSkills(
            data.skills
              .filter((s) => !s.disabled)
              .sort((a, b) => Number(b.pinned) - Number(a.pinned)),
          );
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [workspaceId, open]);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (!picker.current?.contains(event.target as Node)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
      picker.current?.querySelector<HTMLButtonElement>("button")?.focus();
    };
    window.addEventListener("pointerdown", dismiss, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("pointerdown", dismiss, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  return (
    <div className="agent-skill-picker" ref={picker}>
      <button
        type="button"
        aria-label={uiText("Choose skills")}
        aria-expanded={open}
        title={uiText("Choose skills")}
        popoverTarget={menuId}
        onClick={() => {
          const rect = picker.current!.getBoundingClientRect();
          setPosition({
            left: Math.max(8, Math.min(rect.left, innerWidth - 368)),
            top: Math.max(8, rect.top - 390),
          });
        }}
      >
        <Icon name="bot" size={16} />
        {selected.length > 0 && <span>{selected.length}</span>}
      </button>
      <div
        ref={menu}
        id={menuId}
        popover="auto"
        style={position}
        onToggle={(e) => setOpen(e.newState === "open")}
        className="agent-skill-menu"
        role="group"
        aria-label={uiText("Skills for next message")}
      >
        <header>
          <strong>{uiText("Skills for this request")}</strong>
          <button
            type="button"
            aria-label={uiText("Close skills")}
            onClick={close}
          >
            <Icon name="close" size={14} />
          </button>
        </header>
        <p>
          {uiText(
            "The agent asks before applying selected or suggested skills.",
          )}
        </p>
        {skills.map((skill) => (
          <label key={skill.id}>
            <input
              type="checkbox"
              checked={selected.includes(skill.id)}
              onChange={(e) =>
                onChange(
                  e.target.checked
                    ? [...selected, skill.id]
                    : selected.filter((id) => id !== skill.id),
                )
              }
            />
            <span>
              {skill.name}
              {skill.pinned && <Icon name="pin" size={11} />}
              <small>{skill.description}</small>
            </span>
          </label>
        ))}
        {!skills.length && !error && (
          <p>{uiText("No enabled skills in this project yet.")}</p>
        )}
        {error && <p role="alert">{error}</p>}
        <button
          type="button"
          onClick={() => {
            close();
            useOS.getState().openSettings("agent");
          }}
        >
          {uiText("Manage skills")}
        </button>
      </div>
    </div>
  );
}
