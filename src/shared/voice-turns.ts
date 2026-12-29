import { t as uiText } from "./i18n";
/** Recognition results may finish out of order. Only the oldest utterance can
 * dispatch; edits and interruptions hold it for explicit review. */
export class VoiceInbox<T extends { id: string; text: string }> {
  private entries = new Map<
    string,
    { turn: T; final: boolean; held: boolean; edited: boolean }
  >();
  get size() {
    return this.entries.size;
  }
  start(turn: T) {
    if (this.entries.has(turn.id)) return;
    if (this.entries.size >= 12)
      throw Error(
        uiText(
          "Several voice requests need review. Send or discard them before continuing.",
        ),
      );
    this.entries.set(turn.id, {
      turn: { ...turn },
      final: false,
      held: false,
      edited: false,
    });
  }
  update(id: string, text: string, final: boolean) {
    const item = this.entries.get(id);
    if (!item || item.final) return;
    if (!item.edited) item.turn.text = text;
    item.final = final;
    if (final && !item.turn.text.trim()) this.entries.delete(id);
  }
  head() {
    return this.entries.values().next().value;
  }
  get(id: string) {
    return this.entries.get(id);
  }
  hold() {
    const item = this.head();
    if (item) item.held = true;
  }
  edit(text: string) {
    const item = this.head();
    if (item) {
      item.turn.text = text;
      item.held = true;
      item.edited = true;
    }
  }
  remove(id: string) {
    this.entries.delete(id);
  }
  preserve() {
    for (const [id, item] of this.entries) {
      if (!item.turn.text.trim()) this.entries.delete(id);
      else {
        item.final = true;
        item.held = true;
      }
    }
  }
}
