/**
 * Enter sends and Shift+Enter breaks the line, but never mid-IME: Enter also
 * commits a pinyin composition. `isComposing` covers that in Chrome and
 * Firefox. Safari ends the composition before the keydown, so the committing
 * Enter arrives with isComposing false and only the legacy keyCode 229 ("the
 * IME handled this key") gives it away.
 */
export function isSubmitEnter(event: {
  key: string;
  shiftKey: boolean;
  keyCode: number;
  nativeEvent: { isComposing: boolean };
}): boolean {
  return (
    event.key === "Enter" &&
    !event.shiftKey &&
    !event.nativeEvent.isComposing &&
    event.keyCode !== 229
  );
}
