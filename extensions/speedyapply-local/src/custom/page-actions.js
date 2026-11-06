import { JobsSubmissionGuard } from "./submission-guard.js";
import { JobsFormPipeline } from "./form-pipeline.js";
export var JobsPageActions;
let initialized = false;
export function initializePageActions() {
  if (initialized) return;
  initialized = true;
  (() => {
    const allowed = () =>
      JobsSubmissionGuard?.allowed() !== false &&
      JobsFormPipeline?.live?.() !== false;
    // Bind a caller's liveness check to the queue operation current at entry,
    // so a pause followed by resume never revives an older asynchronous write.
    const guard = (check) => JobsSubmissionGuard?.guard(check) || check;
    const live = (check) => allowed() && check();
    const when = (action) => allowed() && action();
    const click = (node) => allowed() && (node.click(), true);
    // A pointer press as a person makes it: the focused field loses focus
    // (sites commit typed values on blur), then down/up precede one click.
    // Some submit overlays ignore a bare click() although a person's works.
    const press = (node) => {
      if (!allowed()) return false;
      const doc = node.ownerDocument,
        view = doc.defaultView;
      const active = doc.activeElement;
      if (active && active !== node && active.matches?.("input,textarea"))
        active.blur();
      const box = node.getBoundingClientRect();
      const init = {
        bubbles: true,
        cancelable: true,
        composed: true,
        view,
        button: 0,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
      };
      const Pointer = view.PointerEvent || view.MouseEvent;
      const pointer = {
        ...init,
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
      };
      node.dispatchEvent(
        new Pointer("pointerdown", { ...pointer, buttons: 1 }),
      );
      node.dispatchEvent(
        new view.MouseEvent("mousedown", { ...init, buttons: 1, detail: 1 }),
      );
      node.dispatchEvent(new Pointer("pointerup", pointer));
      node.dispatchEvent(
        new view.MouseEvent("mouseup", { ...init, detail: 1 }),
      );
      if (!allowed() || !node.isConnected) return false;
      node.click();
      return true;
    };
    const dispatch = (node, event) => allowed() && node.dispatchEvent(event);
    JobsPageActions = Object.freeze({
      allowed,
      guard,
      live,
      when,
      click,
      press,
      dispatch,
    });
  })();
}
