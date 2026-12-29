import { t as uiText, locale } from "../../../shared/i18n";
import { IconButton } from "./IconButton";
import { FilePreview } from "./FilePreview";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent,
  type KeyboardEvent,
} from "react";
import {
  FileEntryMenu,
  FolderPath,
  useFileMenuDismiss,
  type Entry,
  type FileMenuTarget,
  type FileCommand,
} from "./FileControls";
import type { BrowserWindowState } from "../../../shared/contracts";
import { useOS } from "../os/store";
import { guardDocuments } from "../os/close";
import { Icon } from "./Icon";
import "../design/overview-files.css";
const parentOf = (path: string) => path.split("/").slice(0, -1).join("/");
const inside = (path: string, folder: string) =>
  path === folder || path.startsWith(folder + "/");
const columnsFor = (path: string) => [
  "",
  ...path
    .split("/")
    .filter(Boolean)
    .map((_, i, parts) => parts.slice(0, i + 1).join("/")),
];

function fileIcon(entry: Entry) {
  if (entry.kind === "directory") return "files";
  if (entry.kind === "link") return "attach";
  if (/\.(png|jpe?g|avif|gif|webp|svg)$/i.test(entry.name)) return "image";
  if (/\.(txt|md|mdx)$/i.test(entry.name)) return "edit";
  return "file";
}
function fileSize(bytes: number) {
  const scale =
    bytes < 1024
      ? 0
      : Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 3);
  return (
    (bytes / 1024 ** scale).toLocaleString(locale(), {
      maximumFractionDigits: 1,
    }) +
    " " +
    ["B", "KB", "MB", "GB"][scale]
  );
}
const recentFirst = (a: Entry, b: Entry) =>
  b.modified.localeCompare(a.modified) || byName(a, b);
const byName = (a: Entry, b: Entry) =>
  Number(b.kind === "directory") - Number(a.kind === "directory") ||
  a.name.localeCompare(b.name, locale(), { numeric: true });
type Folder = { path: string; token: string } | null;
export function Files({ item }: { item: BrowserWindowState }) {
  return (
    <WorkspaceFiles
      key={item.workspaceId}
      workspaceId={item.workspaceId}
      windowId={item.id}
    />
  );
}

/** The same folder browser can stand alone or live inside workspace Overview. */
export function WorkspaceFiles({
  workspaceId,
  windowId,
  onOpenFiles,
}: {
  workspaceId: string;
  windowId?: string;
  onOpenFiles?: () => void;
}) {
  const embedded = !!onOpenFiles;
  const workspaceTitle = useOS(
    (state) =>
      state.workspaces.find((workspace) => workspace.id === workspaceId)
        ?.title ?? uiText("Project"),
  );
  const heading = (
    <span className="files-heading">
      <strong>{uiText("Project files")}</strong>
      {!embedded && <span title={workspaceTitle}>{workspaceTitle}</span>}
    </span>
  );
  const contentId = useId();
  const [collapsed, setCollapsed] = useState(false);
  const [root, setRoot] = useState<Folder>(null);
  const currentRoot = useRef<Folder>(null);
  const [children, setChildren] = useState<Record<string, Entry[]>>({});
  const columnsRef = useRef<HTMLDivElement>(null);
  const location = useOS(
    (s) => s.workspaces.find((w) => w.id === workspaceId)?.filesLocation,
  );
  const directory =
    root && location?.token === root.token ? location.directory : "";
  function setDirectory(path: string) {
    if (root && path !== directory)
      useOS.getState().setFilesLocation(workspaceId, root.token, path);
  }
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState(embedded ? "recent" : "name");
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const term = query.trim().toLocaleLowerCase();
  const current = Object.hasOwn(children, directory)
    ? children[directory]
    : undefined;
  const visible = (current ?? [])
    .filter((e) => e.name.toLocaleLowerCase().includes(term))
    .sort(sort === "recent" ? recentFirst : byName);
  const date = new Intl.DateTimeFormat(locale(), {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  useEffect(() => {
    setExpanded(false);
    setQuery("");
    setSelected((old) =>
      old?.path === directory || (old && parentOf(old.path) === directory)
        ? old
        : null,
    );
  }, [directory, root?.token]);
  const [selected, setSelected] = useState<Entry | null>(null);
  const columns = columnsFor(directory);
  const folderMenu = useRef<HTMLDetailsElement>(null);
  const [folderOpen, setFolderOpen] = useState(false);
  const closeFolder = useCallback(() => {
    if (folderMenu.current) folderMenu.current.open = false;
  }, []);
  useFileMenuDismiss(folderMenu, folderOpen, closeFolder);
  const [menu, setMenu] = useState<FileMenuTarget | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [renaming, setRenaming] = useState<Entry | null>(null);
  const drag = useRef<Entry | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  function finishDrag() {
    drag.current = null;
    setDropTarget(null);
  }
  useEffect(() => {
    closeMenu();
    closeFolder();
    setRenaming(null);
    setNewName(null);
    finishDrag();
  }, [root?.token, directory, collapsed]);
  useEffect(() => {
    if (!root) return;
    void safely(async () => {
      for (const path of columns)
        if (!Object.hasOwn(children, path)) await list(path);
    });
    requestAnimationFrame(() => {
      const el = columnsRef.current;
      if (el) el.scrollLeft = el.scrollWidth;
    });
  }, [directory, root?.token]);
  const [details, setDetails] = useState(true);
  useEffect(() => {
    if (details && selected && columnsRef.current) {
      const el = columnsRef.current;
      el.scrollLeft = el.scrollWidth;
    }
  }, [details, selected?.path]);
  const [error, setError] = useState("");
  const [unavailable, setUnavailable] = useState<{
    path: string;
    issue: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState<string | null>(null);
  const call = (action: string, extra = {}) =>
    window.pagi.folder({
      workspaceId,
      token: root?.token,
      action,
      ...extra,
    });
  const safely = async (fn: () => Promise<void>) => {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      const status = await call("status").catch(() => null);
      if (status?.issue && status.path) {
        setUnavailable(status);
        setChildren({});
        setSelected(null);
      } else {
        setError(
          String(e).includes("File selection changed") ||
            String(e).includes("Parent folder does not exist")
            ? uiText(
                "The selected item changed. Refresh the folder and try again.",
              )
            : uiText(
                "The file operation could not be completed. Please try again.",
              ),
        );
      }
    } finally {
      setBusy(false);
    }
  };
  async function list(path: string, grant = root) {
    if (!grant) return;
    const entries: Entry[] = await window.pagi.folder({
      workspaceId,
      token: grant.token,
      action: "list",
      path,
    });
    // A result from an old folder must never overwrite a newly connected one.
    if (currentRoot.current?.token !== grant.token) return;
    entries.sort(byName);
    setChildren((old) => ({ ...old, [path]: entries }));
    setSelected((old) =>
      old && parentOf(old.path) === path
        ? (entries.find((e) => e.path === old.path) ?? null)
        : old,
    );
  }
  function acceptFolder(grant: Folder) {
    const changed =
      grant?.token !== currentRoot.current?.token ||
      grant?.path !== currentRoot.current?.path;
    setUnavailable(null);
    currentRoot.current = grant;
    setRoot(grant);
    if (changed) {
      setChildren({});
      setSelected(null);
      setNewName(null);
    }
  }
  async function refresh() {
    let grant: Folder;
    try {
      grant = await call("info");
    } catch (error) {
      acceptFolder(null);
      const status = await call("status").catch(() => undefined);
      if (status?.path === null) return;
      throw error;
    }
    acceptFolder(grant);
    if (!grant) return;
    const latest = useOS
      .getState()
      .workspaces.find((w) => w.id === workspaceId)?.filesLocation;
    const path = latest?.token === grant.token ? latest.directory : "";
    // Discard cached subfolders after a move without blanking visible columns.
    setChildren((old) =>
      Object.fromEntries(
        columnsFor(path)
          .filter((key) => Object.hasOwn(old, key))
          .map((key) => [key, old[key]]),
      ),
    );
    for (const column of columnsFor(path)) await list(column, grant);
  }
  function notifyChange() {
    window.dispatchEvent(
      new CustomEvent("workspace-files-changed", {
        detail: { workspaceId, source: contentId },
      }),
    );
  }
  useEffect(() => {
    void safely(refresh);
  }, [workspaceId]);
  useEffect(() => {
    const changed = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (
        detail?.source === contentId ||
        (detail?.workspaceId && detail.workspaceId !== workspaceId)
      )
        return;
      void safely(refresh);
    };
    window.addEventListener("workspace-files-changed", changed);
    return () => window.removeEventListener("workspace-files-changed", changed);
  }, [root, directory, workspaceId]);
  async function changeFolder(action: string) {
    if (!(await guardDocuments(workspaceId))) return;
    const g = await call(action);
    if (action === "choose" && !g) return;
    const state = useOS.getState();
    state.workspaces
      .find((w) => w.id === workspaceId)
      ?.windows.filter((w) => w.kind === "document")
      .forEach((w) => state.close(w.id, w.workspaceId));
    acceptFolder(g);
    if (g) await list("", g);
    notifyChange();
  }
  function open(e: Entry) {
    if (e.kind === "file")
      useOS.getState().peer(workspaceId, "document", e.path);
  }
  function select(e: Entry, parent: string) {
    setSelected(e);
    setDirectory(e.kind === "directory" ? e.path : parent);
    if (windowId) useOS.getState().update(windowId, { url: e.path });
  }
  function reveal(path = "") {
    void safely(() => call("reveal", { path }));
  }
  function fileCommand(entry: Entry, command: FileCommand) {
    if (command === "open") {
      if (entry.kind === "directory") select(entry, parentOf(entry.path));
      else open(entry);
    } else if (command === "reveal") reveal(entry.path);
    else if (command === "rename") {
      setError("");
      setCreatingFolder(false);
      setRenaming(entry);
      setNewName(entry.name);
    } else void safely(() => changeEntry(entry));
  }
  async function changeEntry(entry: Entry, destination?: string) {
    const state = useOS.getState();
    const workspace = state.workspaces.find((w) => w.id === workspaceId);
    if (!workspace || !root || !entry.identity) return;
    if (
      workspace.windows.some(
        (w) => w.kind === "document" && w.refId && inside(w.refId, entry.path),
      )
    ) {
      setError(
        uiText(
          "Close open documents in this selection before moving, renaming or trashing it.",
        ),
      );
      return;
    }
    const result = await call(destination ? "move" : "trash", {
      path: entry.path,
      identity: entry.identity,
      destination,
    });
    if (currentRoot.current?.token !== root.token || result.canceled) return;
    if (result.error) {
      setError(result.error);
      return;
    }
    if (!result.changed) return;
    setNewName(null);
    setRenaming(null);
    setQuery("");
    setSelected(null);
    const next = inside(directory, entry.path)
      ? destination
        ? destination + directory.slice(entry.path.length)
        : parentOf(entry.path)
      : directory;
    setDirectory(next);
    if (windowId) state.update(windowId, { url: destination ?? next });
    if (result.history === false)
      state.setNotice(
        uiText(
          "The file change succeeded, but ONO could not update version history.",
        ),
        true,
      );
    else if (!destination)
      state.setNotice(uiText("Moved “{0}” to the Trash.", entry.name));
    else if (parentOf(entry.path) !== parentOf(destination))
      state.setNotice(
        uiText(
          "Moved “{0}” to {1}.",
          entry.name,
          parentOf(destination) || uiText("project root"),
        ),
      );
    notifyChange();
    await refresh();
  }
  function dropZone(path: string) {
    function accepts(event: DragEvent) {
      const entry = drag.current;
      return (
        !busy &&
        entry &&
        !inside(path, entry.path) &&
        parentOf(entry.path) !== path &&
        event.dataTransfer.types.includes("application/x-ono-project-entry")
      );
    }
    return {
      "data-drop-target": dropTarget === path || undefined,
      onDragOver(event: DragEvent) {
        event.stopPropagation();
        if (!accepts(event)) {
          setDropTarget(null);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        setDropTarget(path);
      },
      onDragLeave(event: DragEvent) {
        if (
          event.relatedTarget instanceof Node &&
          event.currentTarget.contains(event.relatedTarget)
        )
          return;
        setDropTarget((old) => (old === path ? null : old));
      },
      onDrop(event: DragEvent) {
        event.preventDefault();
        event.stopPropagation();
        const entry = drag.current;
        const valid =
          accepts(event) &&
          entry?.identity ===
            event.dataTransfer.getData("application/x-ono-project-entry");
        finishDrag();
        if (valid && entry)
          void safely(() =>
            changeEntry(entry, [path, entry.name].filter(Boolean).join("/")),
          );
      },
    };
  }
  function entryActions(entry: Entry) {
    if (!entry.identity) return {};
    return {
      draggable: !busy,
      "aria-haspopup": "menu" as const,
      "data-menu-target": menu?.entry.path === entry.path || undefined,
      onContextMenu(event: MouseEvent<HTMLButtonElement>) {
        event.preventDefault();
        if (busy) return;
        const source = event.currentTarget;
        const rect = source.getBoundingClientRect();
        setMenu({
          entry,
          source,
          x: event.clientX || rect.left,
          y: event.clientY || rect.bottom,
        });
      },
      onDragStart(event: DragEvent<HTMLButtonElement>) {
        if (busy) {
          event.preventDefault();
          return;
        }
        closeMenu();
        drag.current = entry;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(
          "application/x-ono-project-entry",
          entry.identity!,
        );
      },
      onDragEnd: finishDrag,
      ...(entry.kind === "directory" ? dropZone(entry.path) : {}),
    };
  }
  function entryShortcut(
    event: KeyboardEvent<HTMLButtonElement>,
    entry: Entry,
  ) {
    if (!entry.identity || busy) return;
    if (event.key === "F2" || (event.metaKey && event.key === "Backspace")) {
      event.preventDefault();
      event.stopPropagation();
      fileCommand(entry, event.key === "F2" ? "rename" : "trash");
    } else if (
      event.key === "ContextMenu" ||
      (event.shiftKey && event.key === "F10")
    ) {
      event.preventDefault();
      const source = event.currentTarget;
      const rect = source.getBoundingClientRect();
      setMenu({ entry, source, x: rect.left, y: rect.bottom });
    }
  }
  function folderColumn(path: string, index: number) {
    const entries =
      path === directory
        ? visible
        : Object.hasOwn(children, path)
          ? children[path]
          : [];
    const selectedPath =
      columns[index + 1] ??
      (selected && parentOf(selected.path) === path
        ? selected?.path
        : undefined);
    const selectedVisible = entries.some(
      (entry) => entry.path === selectedPath,
    );
    return (
      <div
        className="file-column"
        key={path}
        data-directory={path}
        {...dropZone(path)}
      >
        <h3>
          <button
            onClick={() => {
              setDirectory(path);
              setSelected(null);
            }}
          >
            {path.split("/").pop() || root?.path.split("/").pop()}
          </button>
          <small>{entries.length}</small>
        </h3>
        <div
          role="listbox"
          aria-label={uiText("Files in {0}", path || uiText("project root"))}
          onKeyDown={(event) => {
            const items = Array.from(
              event.currentTarget.querySelectorAll<HTMLButtonElement>(
                "[role=option]",
              ),
            );
            const at = items.indexOf(
              document.activeElement as HTMLButtonElement,
            );
            let next = at;
            if (event.key === "ArrowDown")
              next = Math.min(items.length - 1, at + 1);
            else if (event.key === "ArrowUp") next = Math.max(0, at - 1);
            else if (event.key === "Home") next = 0;
            else if (event.key === "End") next = items.length - 1;
            else if (event.key === "ArrowLeft" && index > 0) {
              event.preventDefault();
              const parent = columns[index - 1];
              setDirectory(parent);
              setSelected(null);
              const previous =
                columnsRef.current?.querySelectorAll(".file-column")[index - 1];
              previous
                ?.querySelector<HTMLButtonElement>("[aria-selected=true]")
                ?.focus();
              return;
            } else if (event.key === "ArrowRight") {
              event.preventDefault();
              columnsRef.current
                ?.querySelectorAll(".file-column")
                [index + 1]?.querySelector<HTMLButtonElement>("[role=option]")
                ?.focus();
              return;
            } else if (
              event.key.length === 1 &&
              !event.metaKey &&
              !event.ctrlKey &&
              event.key !== " "
            ) {
              const found = entries.findIndex(
                (e, i) =>
                  i > at &&
                  e.name
                    .toLocaleLowerCase()
                    .startsWith(event.key.toLocaleLowerCase()),
              );
              next =
                found >= 0
                  ? found
                  : entries.findIndex((e) =>
                      e.name
                        .toLocaleLowerCase()
                        .startsWith(event.key.toLocaleLowerCase()),
                    );
            } else return;
            event.preventDefault();
            if (items[next]) {
              items[next].focus();
              select(entries[next], path);
            }
          }}
        >
          {entries.map((e, i) => (
            <button
              key={e.path}
              className="file-column-entry"
              {...entryActions(e)}
              role="option"
              aria-selected={selectedPath === e.path}
              title={e.name}
              aria-label={e.name}
              tabIndex={
                selectedPath === e.path || (i === 0 && !selectedVisible)
                  ? 0
                  : -1
              }
              onClick={() => select(e, path)}
              onDoubleClick={() => open(e)}
              onKeyDown={(event) => {
                entryShortcut(event, e);
                if (event.key === "Enter") {
                  event.preventDefault();
                  e.kind === "directory" ? select(e, path) : open(e);
                }
              }}
            >
              <Icon name={fileIcon(e)} size={16} />
              <span>{e.name}</span>
              {e.kind === "directory" ? (
                <Icon name="right" size={12} />
              ) : (
                <small>{e.kind === "file" ? fileSize(e.size) : "↗"}</small>
              )}
            </button>
          ))}
          {!entries.length && (
            <p className="tree-empty">
              {Object.hasOwn(children, path)
                ? path === directory && term
                  ? uiText("No matching files")
                  : uiText("Empty folder")
                : uiText("Loading files…")}
            </p>
          )}
        </div>
      </div>
    );
  }
  return (
    <section
      className={`files-content explorer ${embedded ? "embedded-files" : ""} ${collapsed ? "collapsed" : ""}`}
      aria-label={uiText("Project Files")}
    >
      <div className="document-toolbar">
        {embedded ? (
          <button
            className="files-section-toggle"
            aria-label={uiText("Project Files")}
            aria-expanded={!collapsed}
            aria-controls={contentId}
            onClick={() => setCollapsed(!collapsed)}
          >
            <Icon
              name="right"
              size={14}
              style={{ transform: collapsed ? undefined : "rotate(90deg)" }}
            />
            <Icon name="files" size={18} />
            {heading}
          </button>
        ) : (
          <>
            <Icon name="files" />
            {heading}
          </>
        )}
        {!embedded && root && !unavailable ? (
          <FolderPath
            path={[root.path, directory].filter(Boolean).join("/")}
            open={(levelsUp) =>
              void safely(() =>
                call("finder-directory", { path: directory, levelsUp }),
              )
            }
          />
        ) : (
          <span className="toolbar-spacer" />
        )}
        {onOpenFiles && (
          <button className="open-files-view" onClick={onOpenFiles}>
            <Icon name="expand" size={15} />
            {" " + uiText("Open Files")}
          </button>
        )}
        {!embedded && !unavailable && (
          <>
            {root && (
              <IconButton
                title={uiText("Show in Finder")}
                onClick={() => reveal()}
              >
                <Icon name="finder" size={18} />
              </IconButton>
            )}
            <IconButton
              title={
                details
                  ? uiText("Hide file details")
                  : uiText("Show file details")
              }
              aria-label={uiText("File details")}
              aria-pressed={details}
              onClick={() => setDetails(!details)}
            >
              <Icon name="info" />
            </IconButton>
            <details
              className="folder-menu"
              ref={folderMenu}
              data-os-menu=""
              onToggle={(event) => setFolderOpen(event.currentTarget.open)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && event.currentTarget.open) {
                  event.preventDefault();
                  closeFolder();
                  event.currentTarget.querySelector("summary")?.focus();
                }
              }}
            >
              <summary
                aria-label={uiText("Folder options")}
                title={uiText("Folder options")}
              >
                <Icon name="more" size={18} />
              </summary>
              <div
                className="folder-menu-options"
                onClick={(e) =>
                  e.currentTarget.closest("details")?.removeAttribute("open")
                }
              >
                <button
                  disabled={busy}
                  onClick={() => void safely(() => changeFolder("choose"))}
                >
                  {uiText("Choose folder…")}
                </button>
                <button
                  disabled={busy}
                  onClick={() => void safely(() => changeFolder("create"))}
                >
                  {uiText("Use default folder")}
                </button>
                {root && (
                  <button
                    disabled={busy}
                    onClick={() =>
                      void safely(() => changeFolder("disconnect"))
                    }
                  >
                    {uiText("Disconnect")}
                  </button>
                )}
              </div>
            </details>
          </>
        )}
      </div>
      <div className="explorer-contents" id={contentId} hidden={collapsed}>
        {error && (
          <p className="surface-error" role="alert">
            {error}
          </p>
        )}
        {unavailable ? (
          <div className="folder-recovery" role="status">
            <Icon name="files" size={36} />
            <h2>{uiText("Project folder unavailable")}</h2>
            <p>
              {uiText(
                unavailable.issue === "missing"
                  ? "This folder could not be found. It may have been moved, deleted, or be on a disconnected drive."
                  : "This folder has changed or cannot be accessed. Reconnect it to confirm access.",
              )}
            </p>
            <dl>
              <dt>{uiText("Previous folder location")}</dt>
              <dd>{unavailable.path}</dd>
            </dl>
            <p>
              {uiText(
                "Reconnect an existing folder, or create a new empty folder for this project. Your project and conversations will stay in place.",
              )}
            </p>
            <div className="folder-recovery-actions">
              <button
                disabled={busy}
                onClick={() => void safely(() => changeFolder("choose"))}
              >
                {uiText("Reconnect folder…")}
              </button>
              <button
                disabled={busy}
                onClick={() => void safely(() => changeFolder("create"))}
              >
                {uiText("Create new folder")}
              </button>
            </div>
          </div>
        ) : !root ? (
          <div className="folder-empty">
            <h1>{uiText("Your project files")}</h1>
            <p>
              {uiText(
                "Choose a local folder to browse files and open documents.",
              )}
            </p>
            <button onClick={() => void safely(() => changeFolder("choose"))}>
              {uiText("Choose folder…")}
            </button>
          </div>
        ) : (
          <>
            {menu && (
              <FileEntryMenu
                target={menu}
                close={closeMenu}
                run={(command) => fileCommand(menu.entry, command)}
              />
            )}
            {embedded && (
              <nav
                className="file-breadcrumbs"
                aria-label={uiText("Folder path")}
                title={root.path}
              >
                <button
                  onClick={() => {
                    setDirectory("");
                    setSelected(null);
                  }}
                >
                  {root.path.split("/").pop()}
                </button>
                {directory
                  .split("/")
                  .filter(Boolean)
                  .map((part, i, parts) => (
                    <span key={i}>
                      {" "}
                      /{" "}
                      <button
                        onClick={() => {
                          setDirectory(parts.slice(0, i + 1).join("/"));
                          setSelected(null);
                        }}
                      >
                        {part}
                      </button>
                    </span>
                  ))}
              </nav>
            )}
            <div className="explorer-actions">
              <label className="file-search">
                <Icon name="search" size={15} />
                <input
                  type="search"
                  placeholder={uiText("Filter this folder")}
                  aria-label={uiText("Filter this folder")}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setExpanded(false);
                  }}
                />
              </label>
              <select
                aria-label={uiText("Sort files")}
                value={sort}
                onChange={(e) => setSort(e.target.value)}
              >
                <option value="name">{uiText("Name")}</option>
                <option value="recent">{uiText("Newest first")}</option>
              </select>
              <button
                title={uiText("Refresh")}
                aria-label={uiText("Refresh")}
                disabled={busy}
                onClick={() => void safely(refresh)}
              >
                <Icon name="reload" size={16} />
              </button>
              <button
                title={uiText("New folder")}
                aria-label={uiText("New folder")}
                onClick={() => {
                  setRenaming(null);
                  setCreatingFolder(true);
                  setNewName("");
                  setError("");
                }}
              >
                <Icon name="files" size={16} />
                <span>{uiText("New folder")}</span>
              </button>
              <button
                className="create-document"
                onClick={() => {
                  setRenaming(null);
                  setCreatingFolder(false);
                  setNewName("notes.md");
                  setError("");
                }}
              >
                <Icon name="plus" size={15} />
                {uiText("New document")}
              </button>
            </div>
            {newName !== null && (
              <form
                className="new-document"
                data-os-menu=""
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    setNewName(null);
                    setRenaming(null);
                    setError("");
                  }
                }}
                onSubmit={(event) => {
                  event.preventDefault();
                  void safely(async () => {
                    const name = newName.trim();
                    if (
                      !name ||
                      name === "." ||
                      name === ".." ||
                      /[\\/\x00-\x1f]/.test(name)
                    ) {
                      setError(uiText("Choose a name without slashes."));
                      return;
                    }
                    if (renaming) {
                      await changeEntry(
                        renaming,
                        [parentOf(renaming.path), name]
                          .filter(Boolean)
                          .join("/"),
                      );
                      return;
                    }
                    if (current?.some((entry) => entry.name === name)) {
                      setError(
                        uiText(
                          "A file or folder with that name already exists.",
                        ),
                      );
                      return;
                    }
                    const path = [directory, name].filter(Boolean).join("/");
                    if (creatingFolder) {
                      await call("mkdir", { path });
                      await list(directory);
                      setNewName(null);
                      setDirectory(path);
                      notifyChange();
                      return;
                    }
                    await call("write", { path, text: "", expected: null });
                    await list(directory);
                    notifyChange();
                    setNewName(null);
                    useOS.getState().peer(workspaceId, "document", path);
                    const w = useOS
                      .getState()
                      .workspaces.find((w) => w.id === workspaceId)!
                      .windows.find(
                        (w) => w.kind === "document" && w.refId === path,
                      )!;
                    useOS.getState().update(w.id, { documentMode: "edit" });
                  });
                }}
              >
                <label>
                  {renaming
                    ? uiText("Rename “{0}”", renaming.name)
                    : (creatingFolder
                        ? uiText("New folder")
                        : uiText("New document")) +
                      " · " +
                      (directory || uiText("project root"))}
                  <input
                    autoFocus
                    key={renaming?.identity ?? String(creatingFolder)}
                    onFocus={(e) => e.target.select()}
                    aria-label={
                      renaming
                        ? uiText("New name")
                        : creatingFolder
                          ? uiText("New folder name")
                          : uiText("New filename")
                    }
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                  />
                </label>
                <button
                  disabled={
                    busy || !newName.trim() || renaming?.name === newName.trim()
                  }
                >
                  {renaming ? uiText("Rename") : uiText("Create")}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setNewName(null);
                    setRenaming(null);
                    setError("");
                  }}
                >
                  {uiText("Cancel")}
                </button>
              </form>
            )}
            {embedded ? (
              <div className="project-file-list">
                {(expanded ? visible : visible.slice(0, 5)).map((entry) => (
                  <button
                    key={entry.path}
                    title={entry.path}
                    {...entryActions(entry)}
                    onKeyDown={(event) => entryShortcut(event, entry)}
                    aria-label={entry.name}
                    disabled={entry.kind === "link"}
                    onClick={() =>
                      entry.kind === "directory"
                        ? setDirectory(entry.path)
                        : open(entry)
                    }
                  >
                    <Icon name={fileIcon(entry)} size={17} />
                    <span>{entry.name}</span>
                    <small>{date.format(new Date(entry.modified))}</small>
                    <small>
                      {entry.kind === "directory"
                        ? uiText("Folder")
                        : entry.kind === "file"
                          ? fileSize(entry.size)
                          : "↗"}
                    </small>
                    <Icon
                      name={entry.kind === "directory" ? "right" : "expand"}
                      size={13}
                    />
                  </button>
                ))}
                {!visible.length && (
                  <p>
                    {!current
                      ? uiText("Loading files…")
                      : term
                        ? uiText("No matching files")
                        : uiText("Empty folder")}
                  </p>
                )}
                {visible.length > 5 && !expanded && (
                  <button
                    className="more-project-files"
                    onClick={() => setExpanded(true)}
                  >
                    {uiText("Show all files")} ({visible.length})
                  </button>
                )}
              </div>
            ) : (
              <div
                className="file-columns"
                ref={columnsRef}
                aria-label={uiText("Project folder columns")}
              >
                {columns.map(folderColumn)}
                {details && selected && (
                  <aside className="file-details">
                    {selected.kind === "file" && (
                      <FilePreview
                        key={selected.path + selected.modified}
                        workspaceId={workspaceId}
                        token={root.token}
                        path={selected.path}
                      />
                    )}

                    <h2>{selected.name}</h2>
                    {selected.kind !== "link" && (
                      <div className="file-detail-actions">
                        {selected.kind === "file" && (
                          <button
                            className="open-project-document"
                            onClick={() => open(selected)}
                          >
                            {uiText("Open in ONO")}
                          </button>
                        )}
                        <button
                          className="show-file-in-finder"
                          onClick={() => reveal(selected.path)}
                        >
                          {uiText("Show in Finder")}
                        </button>
                      </div>
                    )}
                    <dl>
                      <dt>{uiText("Kind")}</dt>
                      <dd>
                        {selected.kind === "file"
                          ? uiText(
                              "{0} file",
                              selected.name.split(".").pop()?.toUpperCase(),
                            )
                          : uiText("Folder")}
                      </dd>
                      <dt>{uiText("Size")}</dt>
                      <dd>
                        {selected.kind === "file"
                          ? fileSize(selected.size)
                          : "—"}
                      </dd>
                      <dt>{uiText("Modified")}</dt>
                      <dd>
                        {new Date(selected.modified).toLocaleString(locale())}
                      </dd>
                      <dt>{uiText("Created")}</dt>
                      <dd>
                        {new Date(selected.created).toLocaleString(locale())}
                      </dd>
                      <dt>{uiText("Location")}</dt>
                      <dd>{selected.path}</dd>
                    </dl>
                  </aside>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
