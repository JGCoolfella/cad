/**
 * The in-place rename box of the FeatureManager trees (part features, assembly components
 * and mates): Enter or leaving the box keeps the typed name, Escape keeps the old one.
 *
 * Enter commits by itself rather than by blurring the box: Chromium (WebView2) dispatches
 * no `blur` event while the page does not have focus, so a commit left to `onBlur` was lost
 * and the box stayed open (the native assembly check's rename, since WebView2 158 creates
 * a check run's window without page focus). Each box ends once: a `blur` after Enter or
 * Escape (the box losing focus as it goes) does nothing.
 */

/** The box as far as the rename needs it (an `HTMLInputElement`). */
export interface RenameInput {
  value: string;
  blur(): void;
}

export interface RenameActions {
  commit(value: string): void;
  cancel(): void;
}

/** Boxes that have ended (committed or cancelled). */
const ended = new WeakSet<RenameInput>();

function end(input: RenameInput, f: () => void) {
  if (ended.has(input)) return;
  ended.add(input);
  f();
}

/** The box lost focus: the typed name is kept. */
export function renameBlur(input: RenameInput, act: RenameActions) {
  end(input, () => act.commit(input.value));
}

/** Enter keeps the typed name, Escape the old one. */
export function renameKeyDown(key: string, input: RenameInput, act: RenameActions) {
  if (key === "Enter") end(input, () => act.commit(input.value));
  else if (key === "Escape") end(input, () => act.cancel());
}
