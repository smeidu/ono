import { t as uiText, locale } from "../../../shared/i18n";
import { useState } from "react";
import type { BrowserWindowState } from "../../../shared/contracts";
import {
  tripInputErrors,
  tripStale,
  type TripValues,
  type TripOption,
} from "../../../shared/trip";
import { useOS } from "../os/store";
import { saveCurrent } from "../os/session";
import { agentBusy } from "../os/agent-state";
import "../design/trip.css";

export function TripPanel({ item }: { item: BrowserWindowState }) {
  const workspace = useOS((s) =>
    s.workspaces.find((w) => w.id === item.workspaceId),
  );
  const [errors, setErrors] = useState<string[]>([]),
    [sending, setSending] = useState(false);
  const panel = item.trip;
  if (!panel || !workspace)
    return <p>{uiText("This trip panel is unavailable.")}</p>;
  const stale = tripStale(panel, workspace.windows);
  const update = (key: keyof TripValues, value: string | number) => {
    if (panel.type !== "preferences") return;
    useOS.getState().update(item.id, {
      trip: {
        ...panel,
        revision: panel.revision + 1,
        values: { ...panel.values, [key]: value },
      },
    });
    setErrors([]);
  };
  async function refresh(summary = false) {
    if (!panel || sending) return;
    if (panel.type === "preferences") {
      const invalid = tripInputErrors(panel.values);
      if (invalid.length) {
        setErrors(invalid);
        return;
      }
    }
    setSending(true);
    setErrors([]);
    try {
      const os = useOS.getState();
      await saveCurrent();
      const created = await window.pagi.intelligence({
        action: "workspace-agent",
        workspaceId: item.workspaceId,
      });
      if (
        !useOS
          .getState()
          .workspaces.find((w) => w.id === item.workspaceId)
          ?.windows.some((w) => w.id === item.id)
      )
        return;
      os.peer(item.workspaceId, "thread", created.threadId, false);
      const agent = useOS
        .getState()
        .workspaces.find((w) => w.id === item.workspaceId)!
        .windows.find((w) => w.refId === created.threadId)!;
      os.update(agent.id, {
        workspaceAgent: true,
        title: uiText("Project Agent"),
      });
      if (useOS.getState().activeWorkspaceId === item.workspaceId)
        os.setCanvasOperator(true);
      await saveCurrent();
      const thread = await window.pagi.intelligence({
        action: "thread",
        workspaceId: item.workspaceId,
        threadId: created.threadId,
      });
      const input =
        summary || panel.type === "preferences"
          ? item.id
          : panel.type === "comparison"
            ? panel.preferencesId
            : panel.comparisonId;
      const text =
        summary || panel.type === "summary"
          ? "Refresh my trip summary with the selected alternatives, sources, decisions and outstanding questions. Leave any booking to me."
          : "Apply my trip preferences and refresh the comparison. Check public sources when allowed, distinguish estimates from observed prices, and flag unknown availability. Do not make a booking.";
      await window.pagi.intelligence({
        action: agentBusy(thread.state) ? "queue-add" : "start",
        workspaceId: item.workspaceId,
        threadId: created.threadId,
        text,
        payload: { canvasInputId: input },
      });
      os.setNotice(
        uiText(
          "Trip request sent to Project Agent. You can keep editing; changed inputs will require a new refresh.",
        ),
      );
    } catch (e) {
      setErrors([
        e instanceof Error ? e.message : uiText("The request could not start."),
      ]);
    } finally {
      setSending(false);
    }
  }
  function openSource(url: string) {
    const os = useOS.getState();
    const existing = os.workspaces
      .find((w) => w.id === item.workspaceId)
      ?.windows.find((w) => w.kind === "web" && w.url === url);
    const id = existing?.id ?? os.open(url, item.workspaceId, "web", false);
    if (
      workspace?.canvas &&
      !workspace.canvas.relationships.some(
        (r) => r.from === id && r.to === item.id,
      )
    )
      os.connectCanvas(item.workspaceId, {
        id: crypto.randomUUID(),
        from: id,
        to: item.id,
        kind: "source-for",
      });
    os.activateWindow(item.workspaceId, id);
  }
  const option = (o: TripOption) => (
    <article className="trip-option" key={o.id}>
      <div className="trip-option-title">
        <h3>{o.title}</h3>
        <span className="trip-evidence">{o.evidence}</span>
      </div>
      <p>{o.description}</p>
      <strong>{o.price || uiText("Price unknown")}</strong>
      <p>
        {uiText("Availability:") + " "}
        {o.availability || uiText("Not confirmed")}
      </p>
      <ul>
        {o.sources.map((s, i) => (
          <li key={i}>
            <button onClick={() => openSource(s.url)}>
              {s.title || new URL(s.url).hostname} ↗
            </button>
            <small>
              {uiText("Observed") + " "}
              {new Date(s.observedAt).toLocaleString(locale())}
            </small>
          </li>
        ))}
      </ul>
      {panel.type === "comparison" && (
        <button
          className="trip-select"
          aria-pressed={panel.selectedId === o.id}
          onClick={() =>
            useOS.getState().update(item.id, {
              trip: {
                ...panel,
                revision: panel.revision + 1,
                selectedId: panel.selectedId === o.id ? null : o.id,
              },
            })
          }
        >
          {panel.selectedId === o.id
            ? uiText("Selected ✓")
            : uiText("Select this option")}
        </button>
      )}
    </article>
  );
  return (
    <section className="trip-content" aria-label={item.title}>
      <header>
        <span className="trip-eyebrow">{uiText("PROJECT PLANNING")}</span>
        <h1>{item.title}</h1>
        <p>
          {panel.type === "preferences"
            ? uiText("Set your brief. Apply when you are ready to research.")
            : uiText(
                "Saved research · Confirm prices and availability on the source website.",
              )}
        </p>
      </header>
      {errors.length > 0 && (
        <ul className="trip-warning" role="alert">
          {errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      )}
      {stale && (
        <p className="trip-warning" role="status">
          {uiText(
            "Inputs have changed or are no longer available. This result needs a refresh.",
          )}
        </p>
      )}
      {panel.type === "preferences" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void refresh();
          }}
        >
          <div className="trip-fields">
            <label>
              {uiText("Departure")}
              <input
                type="date"
                value={panel.values.departure}
                onChange={(e) => update("departure", e.target.value)}
              />
            </label>
            <label>
              {uiText("Return")}
              <input
                type="date"
                value={panel.values.returnDate}
                min={panel.values.departure}
                onChange={(e) => update("returnDate", e.target.value)}
              />
            </label>
            {(["adults", "children"] as const).map((key) => (
              <label key={key}>
                {key === "adults" ? uiText("Adults") : uiText("Children")}
                <input
                  type="number"
                  min={key === "adults" ? 1 : 0}
                  max={20}
                  value={panel.values[key]}
                  onChange={(e) =>
                    update(
                      key,
                      Math.max(
                        key === "adults" ? 1 : 0,
                        Math.min(20, Math.floor(Number(e.target.value) || 0)),
                      ),
                    )
                  }
                />
              </label>
            ))}
            <label>
              {uiText("Budget")}
              <input
                type="number"
                min={0}
                max={10000000}
                step="0.01"
                value={panel.values.budget || ""}
                placeholder={uiText("Enter amount")}
                onChange={(e) =>
                  update(
                    "budget",
                    Math.max(
                      0,
                      Math.min(10000000, Number(e.target.value) || 0),
                    ),
                  )
                }
              />
            </label>
            <label>
              {uiText("Budget basis")}
              <select
                value={panel.values.budgetBasis}
                onChange={(e) => update("budgetBasis", e.target.value)}
              >
                <option value="total">{uiText("Total for the party")}</option>
                <option value="per-person">{uiText("Per person")}</option>
              </select>
            </label>
            <label>
              {uiText("Currency")}
              <select
                value={panel.values.currency}
                onChange={(e) => update("currency", e.target.value)}
              >
                {["EUR", "USD", "GBP", "CHF", "CAD", "AUD", "JPY"].map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          </div>
          <label>
            {uiText("Destinations")}
            <input
              value={panel.values.destinations}
              maxLength={1000}
              placeholder={uiText("Where would you like to explore?")}
              onChange={(e) => update("destinations", e.target.value)}
            />
          </label>
          <label>
            {uiText("Constraints and questions")}
            <textarea
              value={panel.values.constraints}
              maxLength={3000}
              placeholder={uiText(
                "Departure city, accessibility, room needs, or anything else that matters",
              )}
              onChange={(e) => update("constraints", e.target.value)}
            />
          </label>
          <fieldset>
            <legend>{uiText("What matters to you")}</legend>
            <p>
              {uiText(
                "Independent priorities: 0 is less important, 100 is very important.",
              )}
            </p>
            {(
              [
                ["price", uiText("Lower price")],
                ["travelTime", uiText("Shorter travel time")],
                ["family", uiText("Family suitability")],
                ["flexibility", uiText("Flexible cancellation")],
              ] as const
            ).map(([key, label]) => (
              <label className="trip-slider" key={key}>
                {label}
                <output>{panel.values[key]}</output>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={panel.values[key]}
                  aria-label={label}
                  onChange={(e) => update(key, Number(e.target.value))}
                />
              </label>
            ))}
          </fieldset>
          <button className="trip-primary" type="submit" disabled={sending}>
            {sending ? uiText("Sending…") : uiText("Apply preferences")}
          </button>
          <p className="trip-note">
            {uiText(
              "Edits are saved automatically. Apply starts a request with your configured Project Agent; it may use model and search services.",
            )}
          </p>
        </form>
      ) : (
        <>
          <p className="trip-conditions">
            {panel.conditions.departure} → {panel.conditions.returnDate} ·{" "}
            {panel.conditions.adults}
            {" " + uiText("adults,") + " "}
            {panel.conditions.children} {uiText("children ·") + " "}
            {panel.conditions.currency}{" "}
            {panel.conditions.budget.toLocaleString(locale())}{" "}
            {panel.conditions.budgetBasis}
          </p>
          {panel.type === "summary" && (
            <>
              <div className="trip-summary-text">{panel.text}</div>
              <h2>{uiText("Outstanding questions")}</h2>
              <p className="trip-summary-text">
                {panel.unknowns ||
                  uiText(
                    "Confirm final price, availability and terms before booking.",
                  )}
              </p>
            </>
          )}
          <div className="trip-options">{panel.options.map(option)}</div>
          <div className="trip-actions">
            <button disabled={sending} onClick={() => void refresh()}>
              {uiText("Refresh") + " "}
              {panel.type}
            </button>
            {panel.type === "comparison" && (
              <button
                disabled={sending || stale}
                onClick={() => void refresh(true)}
              >
                {uiText("Create summary")}
              </button>
            )}
          </div>
          <p className="trip-note">
            {uiText(
              "Open a source to continue yourself. ONO does not submit a booking or payment.",
            )}
          </p>
        </>
      )}
    </section>
  );
}
