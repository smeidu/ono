import { t as uiText } from "../../../shared/i18n";
import { useOS } from "./store";
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
export async function foundationCheck(progress: (s: string) => void) {
  const initial = useOS.getState();
  const ws = initial.workspaces.find(
    (w) => w.id === initial.activeWorkspaceId,
  )!;
  const report: Record<string, any> = {
    date: new Date().toISOString(),
    checks: [],
    failures: [],
    limits: [
      uiText(
        "Shell RAF measures main renderer pacing, not compositor tearing.",
      ),
      uiText(
        "Physical IME/trackpad and kiosk failure paths require separate native tests.",
      ),
    ],
  };
  const check = (ok: boolean, label: string) => {
    report[ok ? "checks" : "failures"].push(label);
  };
  let recording = false;
  const frames: number[] = [];
  try {
    progress(uiText("Checking fonts, browser isolation and image access…"));
    report.boot = await window.pagi.boot();
    await document.fonts.ready;
    report.fonts = [...document.fonts].map((f) => ({
      family: f.family,
      weight: f.weight,
      status: f.status,
    }));
    report.fontDeclarations = [...document.styleSheets].flatMap((sheet) => {
      try {
        return [...sheet.cssRules]
          .filter((rule) => rule instanceof CSSFontFaceRule)
          .map((rule) => rule.cssText);
      } catch {
        return [];
      }
    });
    report.fontResources = performance
      .getEntriesByType("resource")
      .filter((r) => r.name.includes(".woff2"))
      .map((r) => r.name);
    check(
      report.fonts.length >= 2 &&
        report.fonts.every((f: any) => f.status === "loaded"),
      uiText("Bundled font faces loaded"),
    );
    report.before = await window.pagi.metrics();
    check(
      report.before.guests.every(
        (g: any) =>
          g.sandbox === true &&
          g.contextIsolation === true &&
          g.nodeIntegration === false,
      ),
      uiText("Live guest preferences are sandboxed and isolated"),
    );
    const auth = ws.windows.find(
      (w) => w.url === `${report.boot.fixtureOrigin}/auth`,
    );
    if (!auth)
      throw new Error(
        uiText(
          "Open the five-page browser check first; its local authenticated article is required.",
        ),
      );
    const target = { workspaceId: ws.id, windowId: auth.id };
    const page = await window.pagi.readPage(target);
    const bytes = await window.pagi.imageBytes({
      ...target,
      navigationId: page.navigationId,
      candidateId: page.images[0]?.id,
    });
    report.image = bytes;
    check(
      bytes.bytes > 100 && bytes.mime === "image/png",
      uiText("Authenticated image bytes retrieved through guest session"),
    );
    useOS.getState().focus(auth.id);
    await delay(450);
    try {
      const capture = await window.pagi.capture(target);
      report.captureDataLength = capture.length;
      check(
        capture.startsWith("data:image/png;base64,") && capture.length > 100,
        uiText("Real browser capture returned PNG"),
      );
    } catch (e) {
      report.failures.push(uiText("Capture: {0}", String(e)));
    }
    let rejected = false;
    try {
      await window.pagi.readPage({
        workspaceId: "other-workspace",
        windowId: auth.id,
      });
    } catch {
      rejected = true;
    }
    check(rejected, uiText("Cross-project extraction rejected"));
    rejected = false;
    try {
      await window.pagi.imageBytes({
        ...target,
        navigationId: page.navigationId,
        candidateId: "unknown",
      });
    } catch {
      rejected = true;
    }
    check(rejected, uiText("Unknown image candidate rejected"));
    rejected = false;
    try {
      await window.pagi.imageBytes({
        ...target,
        navigationId: "stale",
        candidateId: page.images[0]?.id,
      });
    } catch {
      rejected = true;
    }
    check(rejected, uiText("Stale image navigation rejected"));
    let last = performance.now();
    recording = true;
    const tick = (now: number) => {
      if (!recording) return;
      frames.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    for (let cycle = 0; cycle < 30; cycle++) {
      progress(
        uiText(
          "Checking motion {0} / 30 — please leave the app in front",
          cycle + 1,
        ),
      );
      if (useOS.getState().activeWorkspaceId !== ws.id)
        throw new Error(
          uiText("Project changed during measurement; run discarded"),
        );
      for (const item of ws.windows) {
        useOS.getState().focus(item.id);
        await delay(130);
      }
      useOS.getState().full();
      await delay(180);
      useOS.getState().full();
      await delay(180);
      for (const item of [...ws.windows].reverse()) {
        useOS.getState().focus(item.id);
        await delay(130);
      }
    }
    recording = false;
    const sorted = frames.slice(2).sort((a, b) => a - b);
    report.frames = {
      samples: sorted.length,
      median: sorted[Math.floor(sorted.length * 0.5)],
      p95: sorted[Math.floor(sorted.length * 0.95)],
      max: Math.max(...sorted),
      over33: sorted.filter((x) => x > 33.4).length,
    };
    report.after = await window.pagi.metrics();
    report.cycles = 30;
    check(
      report.before.guests.length === report.after.guests.length,
      uiText("Guest count retained after 30 traverse/full cycles"),
    );
    check(
      report.frames.p95 < 33.4,
      uiText("95% of shell RAF intervals below 33.4 ms"),
    );
  } catch (e) {
    report.failures.push(String(e));
  } finally {
    recording = false;
    useOS.setState((s) => ({
      workspaces: s.workspaces.map((w) =>
        w.id === ws.id
          ? {
              ...w,
              focusIndex: Math.min(ws.focusIndex, w.windows.length - 1),
              layoutMode: ws.layoutMode,
            }
          : w,
      ),
    }));
    await window.pagi.saveCheck(report);
    progress(
      uiText(
        "Check finished: {0} passed, {1} failed. Report saved locally.",
        report.checks.length,
        report.failures.length,
      ),
    );
  }
  return report;
}
