import { JobsPageActions } from "./page-actions.js";
import { JobsDOMWait } from "./dom-wait.js";
import { controlNote } from "./control-observations.js";

// The adapter identifies its own menu and checks ownership. Never send a
// page-wide Escape or accept a highlighted option to dismiss a probe.
export async function dismissOptionPopup(
  input,
  current,
  open,
  blurOnEscape = false,
) {
  if (!current() || !open()) return;
  const root = input.getRootNode();
  const focus = root.activeElement;
  if (focus && focus !== input && focus !== input.ownerDocument.body) return;
  JobsPageActions.dispatch(
    input,
    new input.ownerDocument.defaultView.KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      keyCode: 27,
      which: 27,
      bubbles: true,
      cancelable: true,
      composed: true,
    }),
  );
  if (blurOnEscape && current() && open() && root.activeElement === input)
    input.blur();
  await waitForPopupClose(input, current, open);
}

export async function waitForPopupClose(input, current, open) {
  const root = input.getRootNode();
  if (current() && open())
    await JobsDOMWait.until(() => !current() || !open(), {
      root,
      timeout: 500,
    });
  if (current() && open())
    controlNote("auto_popup_still_open", input, "options");
}
