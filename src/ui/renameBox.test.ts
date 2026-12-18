import { describe, expect, it } from "vitest";
import { renameBlur, renameKeyDown, type RenameActions, type RenameInput } from "./renameBox";

/** A rename box as Chromium (WebView2) runs it: `blur()` dispatches a `blur` event only
 * while the page has focus. A check run's window may not have it (WebView2 158). */
function box(value: string, pageFocused: boolean) {
  const log: string[] = [];
  const act: RenameActions = { commit: (v) => log.push(`commit ${v}`), cancel: () => log.push("cancel") };
  const input: RenameInput = {
    value,
    blur() {
      if (pageFocused) renameBlur(input, act);
    },
  };
  return { input, act, log };
}

describe("rename box", () => {
  it("Enter keeps the typed name, whether or not the page has focus", () => {
    for (const focused of [true, false]) {
      const { input, act, log } = box("lever", focused);
      renameKeyDown("Enter", input, act);
      expect(log).toEqual(["commit lever"]);
    }
  });
  it("leaving the box keeps the typed name once, also after Enter", () => {
    const { input, act, log } = box("lever", true);
    renameKeyDown("Enter", input, act);
    renameBlur(input, act);
    expect(log).toEqual(["commit lever"]);
    const b = box("pin", true);
    renameBlur(b.input, b.act);
    expect(b.log).toEqual(["commit pin"]);
  });
  it("Escape keeps the old name, also when the box then loses focus", () => {
    const { input, act, log } = box("lever", true);
    renameKeyDown("Escape", input, act);
    renameBlur(input, act);
    expect(log).toEqual(["cancel"]);
  });
  it("other keys only edit", () => {
    const { input, act, log } = box("lever", true);
    renameKeyDown("a", input, act);
    expect(log).toEqual([]);
  });
});
