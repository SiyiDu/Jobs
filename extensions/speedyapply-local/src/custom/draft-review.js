import { createDraftChecklist } from "./draft-checklist.js";
// One checklist across steps, displayed by the shared review surface.
export function createDraftReview(
  root,
  reader,
  reviewSurface,
  assertCurrent,
  checklist = createDraftChecklist(root, reader),
) {
  let revision = null;
  let shownCount = 0;
  const read = async () => {
    const state = await checklist.read();
    assertCurrent();
    if (!state.autoApproveLongDrafts) return state;
    return { ...state, items: state.items.filter((item) => !item.openDraft) };
  };
  const show = (state) => {
    revision = state.revision;
    shownCount = state.items.length;
    reviewSurface.summary(root, reader, state.items);
  };
  return {
    add: checklist.add,
    beforeTarget(action, review, target, selector) {
      return this.beforeFinish({
        action,
        review,
        button:
          target ||
          (selector && (root.ownerDocument || root).querySelector(selector)),
      });
    },
    async beforeFinish({ action, review, button }) {
      const final =
        action === "submit" ||
        review ||
        (action === "fill" &&
          button &&
          /^(?:submit|apply|提交)(?:\b|\s|$)/i.test(
            (button.textContent || button.value || "").trim(),
          ));
      if (!final) return false;
      const state = await read();
      if (!state.items.length || state.approved === state.revision)
        return false;
      show(state);
      return true;
    },
    async confirm() {
      if (revision === null) return;
      const state = await read();
      if (state.revision !== revision || state.items.length > shownCount) {
        show(state);
        throw Error("草稿已改变，请核对更新后的清单");
      }
      await checklist.approve(revision);
      assertCurrent();
      revision = null;
    },
    dispose: checklist.dispose,
  };
}
