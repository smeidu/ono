import { t as uiText } from "../../../shared/i18n";
import { useEffect, useState, type RefObject } from "react";

export function ConversationMinimap({
  scroll,
  messages,
  onNavigate,
}: {
  scroll: RefObject<HTMLDivElement | null>;
  messages: { role: string; text?: string }[];
  onNavigate: () => void;
}) {
  const [active, setActive] = useState(0);
  const [hover, setHover] = useState<number>();
  const [long, setLong] = useState(false);
  const [capacity, setCapacity] = useState(40);
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const update = () => {
      setLong(el.scrollHeight > el.clientHeight * 1.5);
      setCapacity(
        Math.max(8, Math.min(80, Math.floor((el.clientHeight - 40) / 8))),
      );
      const top = el.getBoundingClientRect().top;
      let selected = 0;
      el.querySelectorAll<HTMLElement>("[data-message-index]").forEach(
        (node) => {
          if (node.getBoundingClientRect().top <= top + el.clientHeight / 3)
            selected = Number(node.dataset.messageIndex);
        },
      );
      setActive(selected);
    };
    const observer = new ResizeObserver(update);
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    el.addEventListener("scroll", update, { passive: true });
    update();
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [scroll, messages.length]);
  if (!long || messages.length < 4) return null;
  const count = Math.min(capacity, messages.length);
  return (
    <nav
      className="conversation-minimap"
      aria-label={uiText("Conversation navigation")}
      onMouseLeave={() => setHover(undefined)}
    >
      {Array.from({ length: count }, (_, group) => {
        const start = Math.floor((group * messages.length) / count);
        const end = Math.floor(((group + 1) * messages.length) / count);
        const i =
          hover !== undefined && hover >= start && hover < end ? hover : start;
        const m = messages[i];
        return (
          <button
            key={group}
            aria-label={uiText(
              "Jump to {0} message {1}: {2}",
              m.role === "user" ? "your" : "ONO’s",
              i + 1,
              (m.text ?? "").slice(0, 100),
            )}
            aria-current={
              active >= start && active < end ? "location" : undefined
            }
            data-role={m.role}
            onMouseEnter={() => setHover(start)}
            onMouseMove={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              const ratio = Math.max(
                0,
                Math.min(0.999, (event.clientY - rect.top) / rect.height),
              );
              setHover(start + Math.floor(ratio * (end - start)));
            }}
            onFocus={() => setHover(start)}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
                event.preventDefault();
                setHover(
                  Math.max(
                    start,
                    Math.min(
                      end - 1,
                      i + (event.key === "ArrowRight" ? 1 : -1),
                    ),
                  ),
                );
              }
            }}
            onBlur={() => setHover(undefined)}
            onClick={() => {
              onNavigate();
              const node = scroll.current?.querySelector<HTMLElement>(
                `[data-message-index="${i}"]`,
              );
              if (node && scroll.current)
                scroll.current.scrollTop +=
                  node.getBoundingClientRect().top -
                  scroll.current.getBoundingClientRect().top -
                  12;
            }}
          >
            <span
              style={{
                width: `${Math.min(24, 8 + Math.sqrt(m.text?.length ?? 0))}px`,
              }}
            />
            {hover === i && (
              <span className="minimap-preview" role="tooltip">
                <strong>
                  {m.role === "user" ? uiText("You") : "ONO"} · {i + 1}
                </strong>
                {(m.text ?? uiText("Message")).slice(0, 220)}
              </span>
            )}
          </button>
        );
      })}
    </nav>
  );
}
