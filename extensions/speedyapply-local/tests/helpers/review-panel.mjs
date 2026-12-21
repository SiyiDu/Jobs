import { uiSource } from "./fixture.mjs";
const code = await uiSource(["review-view"]);
// Editor/pipeline unit tests mount the real side-panel view in their synthetic
// document. Transport and absence of in-page UI are tested separately.
export function mountReviewPanel(w) {
  w.eval(code);
  const view = w.createReviewView();
  const host = w.document.createElement("div");
  w.document.body.append(host);
  view.attach(host, host, () => host.remove());
  w.__jobsReviewPresenter = view;
  w.JobsReviewPresenter = view;
  return view;
}
