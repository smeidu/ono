// Upstream event routing, with ONO's callback identity/lifecycle fix (2026-10-04).
import { ipcRenderer } from "electron";

const listeners = new Map<
  string,
  Map<Function, (event: unknown, ...args: any[]) => void>
>();
const keyFor = (extensionId: string, name: string) => `${extensionId}:${name}`;

export const addExtensionListener = (
  extensionId: string,
  name: string,
  callback: Function,
) => {
  const key = keyFor(extensionId, name);
  const group = listeners.get(key) || new Map();
  if (group.has(callback)) return;
  if (!group.size) ipcRenderer.send("crx-add-listener", extensionId, name);
  const wrapper = (_event: unknown, ...args: any[]) => callback(...args);
  group.set(callback, wrapper);
  listeners.set(key, group);
  ipcRenderer.on(`crx-${name}`, wrapper);
};

export const removeExtensionListener = (
  extensionId: string,
  name: string,
  callback: Function,
) => {
  const key = keyFor(extensionId, name);
  const group = listeners.get(key);
  const wrapper = group?.get(callback);
  if (!group || !wrapper) return;
  ipcRenderer.removeListener(`crx-${name}`, wrapper);
  group.delete(callback);
  if (!group.size) {
    listeners.delete(key);
    ipcRenderer.send("crx-remove-listener", extensionId, name);
  }
};
