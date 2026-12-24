import { describe, expect, test } from "bun:test";
import { isSubmitEnter } from "./submit-key";

function press(overrides: { key?: string; shiftKey?: boolean; keyCode?: number; ime?: boolean }) {
  return {
    key: overrides.key ?? "Enter",
    shiftKey: overrides.shiftKey ?? false,
    keyCode: overrides.keyCode ?? 13,
    nativeEvent: { isComposing: overrides.ime ?? false },
  };
}

describe("isSubmitEnter", () => {
  test("a plain Enter sends", () => {
    expect(isSubmitEnter(press({}))).toBe(true);
  });

  test("Shift+Enter and other keys don't", () => {
    expect(isSubmitEnter(press({ shiftKey: true }))).toBe(false);
    expect(isSubmitEnter(press({ key: "a", keyCode: 65 }))).toBe(false);
  });

  test("an Enter that commits a composition doesn't, in either browser style", () => {
    // Chrome and Firefox: still composing.
    expect(isSubmitEnter(press({ ime: true, keyCode: 229 }))).toBe(false);
    // Safari: composition already over, only the keyCode is left.
    expect(isSubmitEnter(press({ ime: false, keyCode: 229 }))).toBe(false);
  });
});
