import {
  canFillNA,
  pendingReviewItem,
  pendingScope,
  answerProgress,
  confirmLabels,
  reviewAnswer,
} from "./completion-issues.js";
import {
  createReviewControl,
  releaseReviewControls,
} from "./review-components.js";
import { stableStringify } from "./stable-value.js";
import { draftSources } from "./draft-sources.js";
import { calendarDate } from "./calendar-date.js";
import {
  completionIssueLabel,
  issueQuestion,
  outsideIssues,
} from "./completion-issues.js";
// Only answers someone other than the person wrote carry a visible label.
const sourceTones = {
  "AI 填写": "ai",
  "AI 补答": "ai",
  待你确认: "confirm",
  提交前核对的草稿: "confirm",
};
// Shared by the side panel and the in-page AI surface. The editor keeps the existing
// versioned write/confirm contract around the shared HeroUI React controls.
export function createReviewView({
  stylesheetHref = "custom/popup.css",
  showReasons = false,
  theme = "",
} = {}) {
  let slot, view, last;
  async function confirmReview(owner) {
    // The page takes only the step this card showed when the person clicked
    // (ai-review confirmStep). Writing the card's unsent answers can let the
    // run attach another step (a submit) meanwhile; that one is shown for its
    // own click, never confirmed by this one.
    const shown = last.data.action || "fill";
    owner.confirming = true;
    owner.confirmError = "";
    render(last.data, last.act);
    try {
      for (const item of owner.items.values()) {
        const result = await item.flush?.();
        if (view !== owner) return;
        if (!result?.ok) throw Error(result?.error || "请检查尚未保存的答案。");
      }
      if (view !== owner) return;
      const result = await owner.act("confirm", undefined, { action: shown });
      if (view !== owner) return;
      if (result?.error) throw Error(result.error);
      owner.confirmed = result === true || result?.ok === true;
      if (!owner.confirmed)
        throw Error(last.data.status || "确认未完成，请检查页面提示。");
    } catch (error) {
      if (view === owner)
        owner.confirmError = /[\u4e00-\u9fff]/.test(error.message || "")
          ? error.message
          : "确认请求失败，请检查页面连接后重试。";
    } finally {
      owner.confirming = false;
      if (view === owner && last) render(last.data, last.act);
    }
  }
  async function locate(id, error) {
    const owner = view;
    error.textContent = "";
    try {
      const result = await owner.act("locate", id);
      if (result?.error) throw Error(result.error);
    } catch (failure) {
      if (view === owner && error.isConnected)
        error.textContent =
          failure.message || "无法定位这个字段，请检查当前页面。";
    }
  }
  function removeView() {
    if (!view) return;
    for (const [node, display] of view.hidden) node.style.display = display;
    releaseReviewControls(view.shadow);
    view.host.remove();
    view = null;
  }
  function editorFor(item, row) {
    let box = item.querySelector(".editor");
    if (!box) {
      box = document.createElement("div");
      box.className = "editor";
      item.append(box);
    }
    scopeChoice(item, row.editor?.kind === "options" ? null : row.editor);
    const editor = row.editor,
      key = stableStringify([editor?.kind, editor?.inputType, editor?.options]);
    const previous = item.reviewRow?.editor;
    item.reviewRow = row;
    function updateShortcut(control) {
      const show = control && canFillNA(item.reviewRow, control.value);
      if (show && !item.fillNA) {
        const button = createReviewControl(
          item.querySelector(".scope-choice"),
          "button",
        );
        button.textContent = "N/A";
        button.onclick = (event) => {
          const current = item.reviewRow;
          const input = box.querySelector(".answer-input");
          if (
            event.isTrusted &&
            !item.pending &&
            input &&
            canFillNA(current, input.value)
          )
            void submit("N/A", input.draftVersion ?? current.editor.version);
        };
        item.fillNA = button;
      }
      if (item.fillNA) {
        item.fillNA.hidden = !show;
        item.fillNA.disabled =
          !show || !!item.pending || !!item.reviewRow.editor.disabled;
      }
    }
    if (row.editor?.kind === "options") {
      if (item.editorKey !== "options") {
        item.editorKey = "options";
        releaseReviewControls(box);
        box.replaceChildren();
        const input = createReviewControl(box, "input");
        input.setAttribute("aria-label", row.question + " 搜索选项");
        input.placeholder = "搜索选项，可留空";
        input.maxLength = 500;
        const button = createReviewControl(box, "button");
        button.type = "button";
        button.textContent = "加载选项";
        const load = () => {
          if (item.pending || item.reviewRow.editor.disabled) return;
          item.pending = 1;
          input.disabled = button.disabled = true;
          button.textContent = "正在加载选项";
          const owner = view;
          item.writing = owner
            .act("options", row.id, {
              query: input.value,
              version: item.reviewRow.editor.version,
            })
            .then((result) => {
              if (result?.error)
                item.querySelector(".error").textContent = result.error;
            })
            .catch(() => {
              item.querySelector(".error").textContent =
                "选项加载失败，请重试。";
            })
            .finally(() => {
              item.pending = 0;
              button.textContent = "加载选项";
              if (view === owner && last) render(last.data, last.act);
            });
        };
        button.onclick = (event) => {
          if (event.isTrusted) load();
        };
        input.onkeydown = (event) => {
          if (event.isTrusted && !event.isComposing && event.key === "Enter") {
            event.preventDefault();
            load();
          }
        };
      }
      item.flush = async () => {
        await item.writing;
        return { ok: true };
      };
      showPageValue(
        row.canKeepBlank && pendingReviewItem(row) ? "保持留空" : "",
      );
      box.querySelectorAll("button,input").forEach((node) => {
        node.disabled = row.editor.disabled || !!item.pending;
      });
      return;
    }
    // One write path: an edit is written to the page when it
    // is committed (a choice, Enter, leaving the field) and at the latest by
    // Confirm, which never discards an answer typed in the card.
    function submit(value, version, acceptCurrent = false, scopeOnly = false) {
      return (item.writing = (async () => {
        if (!view || item.reviewRow.editor?.disabled)
          return { error: "当前不能修改，请稍候。" };
        const owner = view,
          control = box.querySelector("input,textarea,select"),
          revision = control?.draftRevision;
        // Other rows stay usable; the page writes queued answers in order.
        // A choice shows as selected at once while its write is pending.
        item.pending = (item.pending || 0) + 1;
        item.choice = value;
        for (const button of box.querySelectorAll(
          ".choice:not(.use-page-value)",
        ))
          button.setAttribute(
            "aria-pressed",
            String(button.valueKey === value),
          );
        box
          .querySelectorAll("button,input,select,textarea")
          .forEach((node) => (node.disabled = true));
        try {
          const result = await owner.act(
            "answer",
            row.id,
            reviewAnswer(item.reviewRow, value, version, {
              acceptCurrent,
              scopeOnly,
              globalScope: item.globalScope,
              data: last.data,
              advance: !owner.confirming,
              hasDraft: (other) => {
                const card = owner.items.get(other.id);
                return (
                  card?.querySelector("input,textarea,select")?.draftVersion !=
                    null ||
                  (card?.scopeToggled &&
                    pendingScope(other.editor, card.globalScope))
                );
              },
            }),
          );
          if (
            control &&
            control.draftRevision === revision &&
            box.contains(control)
          ) {
            if (result?.ok) control.draftVersion = null;
            control.failedDraft = !result?.ok;
          } else if (control && result?.ok)
            return { error: "卡片中的答案已更改，请重新确认。" };
          if (result?.error)
            item.querySelector(".error").textContent = result.error;
          // What the page says about the withdrawn choice (scopeNotice).
          if (result?.notice)
            item.querySelector(".input-hint").textContent = result.notice;
          return result || { error: "填入失败，请重试。" };
        } catch (error) {
          item.querySelector(".error").textContent =
            error.message || "填入失败，请重试。";
          return { error: error.message };
        } finally {
          item.pending--;
          if (view === owner && last) render(last.data, last.act);
        }
      })());
    }
    function showPageValue(label) {
      const previous = box
        .querySelector(".use-page-value")
        ?.closest("[data-review-control]");
      if (previous) {
        const button = previous.querySelector(".use-page-value");
        if (button.textContent === label) return;
        releaseReviewControls(box, previous);
        previous.remove();
      }
      if (!label) return;
      const button = createReviewControl(box, "button", {
        variant: "secondary",
      });
      button.type = "button";
      button.classList.add("choice", "use-page-value");
      button.textContent = label;
      button.onclick = (event) => {
        if (event.isTrusted && !item.pending)
          void submit(
            item.reviewRow.editor.value,
            item.reviewRow.editor.version,
            true,
          );
      };
    }
    const draft = (control) =>
      control.multiple
        ? [...control.selectedOptions].map((option) => option.value)
        : control.value;
    item.flush = async () => {
      await item.writing;
      const control = box.querySelector("input,textarea,select"),
        current = item.reviewRow.editor,
        value =
          control?.type === "date"
            ? calendarDate(current?.value)?.iso
            : current?.value;
      if (
        control?.draftVersion != null &&
        control.failedDraft &&
        Number.isInteger(control.draftSchemaVersion) &&
        control.draftSchemaVersion === current?.schemaVersion &&
        current.valid === true &&
        stableStringify(draft(control)) === stableStringify(value)
      )
        return submit(value, current.version, true);
      if (control && control.draftVersion != null)
        return submit(draft(control), control.draftVersion);
      // 以后所有公司都这样答 changed on this card alone changes where the
      // page's current answer is saved; it does not accept that answer. A
      // choice made elsewhere (the console) is the page's, never resent.
      return item.scopeToggled && pendingScope(current, item.globalScope)
        ? submit(value, current.version, true, true)
        : { ok: true };
    };
    // Only a display label changed. Keep the actual choices mounted so a
    // late translation never moves focus or discards a selection.
    if (
      item.editorKey !== key &&
      editor?.options &&
      editor.schemaVersion != null &&
      previous?.kind === editor.kind &&
      previous.schemaVersion === editor.schemaVersion &&
      previous.options?.length === editor.options.length &&
      editor.options.every(
        (option, i) => option.value === previous.options[i].value,
      )
    ) {
      const nodes = box.querySelectorAll(
        ".choice:not(.use-page-value),option:not([disabled])",
      );
      if (nodes.length === editor.options.length) {
        nodes.forEach((node, i) => {
          const { label } = editor.options[i];
          if (editor.kind === "buttons") {
            node.textContent = { Yes: "是", No: "否" }[label] || label;
            node.title = label;
          } else node.textContent = label;
        });
        box.querySelector("select")?.setAttribute("aria-label", row.question);
        item.editorKey = key;
      }
    }
    if (item.editorKey !== key) {
      item.editorKey = key;
      releaseReviewControls(box);
      box.replaceChildren();
      if (editor) {
        if (editor.kind === "buttons") {
          for (const option of editor.options) {
            const button =
              /** @type {HTMLButtonElement & {valueKey?:string|boolean}} */ (
                createReviewControl(box, "button", { variant: "secondary" })
              );
            button.type = "button";
            button.classList.add("choice");
            button.textContent =
              { Yes: "是", No: "否" }[option.label] || option.label;
            button.title = option.label;
            button.valueKey = option.value;
            button.onclick = (event) => {
              if (event.isTrusted)
                void submit(option.value, item.reviewRow.editor.version);
            };
          }
        } else {
          const choice = ["select", "multiple"].includes(editor.kind),
            tag = choice
              ? "select"
              : editor.kind === "textarea"
                ? "textarea"
                : "input",
            control =
              /** @type {(HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement)&{draftVersion?:number|null,draftRevision?:number,draftSchemaVersion?:number,failedDraft?:boolean}} */ (
                createReviewControl(
                  box,
                  tag,
                  // React must own the type across hover/focus renders.
                  tag === "input"
                    ? {
                        type:
                          editor.inputType === "search"
                            ? "text"
                            : editor.inputType || "text",
                      }
                    : {},
                )
              );
          control.setAttribute("aria-label", row.question);
          control.setAttribute(
            "aria-describedby",
            `review-hint-${row.id} review-error-${row.id}`,
          );
          control.classList.add("answer-input");
          if (control instanceof HTMLSelectElement) {
            control.multiple = editor.kind === "multiple";
            if (!control.multiple) {
              const placeholder = document.createElement("option");
              placeholder.value = "";
              placeholder.textContent = "请选择";
              placeholder.disabled = true;
              control.append(placeholder);
            }
            for (const option of editor.options) {
              const node = document.createElement("option");
              node.value = String(option.value);
              node.textContent = option.label;
              control.append(node);
            }
          } else if (control instanceof HTMLTextAreaElement) control.rows = 3;
          control.oninput = () => {
            control.draftVersion = item.reviewRow.editor.version;
            control.draftSchemaVersion = item.reviewRow.editor.schemaVersion;
            control.draftRevision = (control.draftRevision || 0) + 1;
            control.failedDraft = false;
            updateShortcut(control);
          };

          control.onchange = (event) => {
            if (!event.isTrusted) return;
            if (editor.kind === "select")
              void submit(
                control.value,
                control.draftVersion ?? item.reviewRow.editor.version,
              );
            else if (editor.kind !== "multiple") void item.flush();
          };
          if (editor.kind === "multiple")
            control.onblur = (event) => {
              if (event.isTrusted) void item.flush();
            };
          if (control.tagName === "INPUT")
            control.onkeydown = (event) => {
              if (
                event.isTrusted &&
                !event.isComposing &&
                event.key === "Enter"
              ) {
                event.preventDefault();
                void item.flush();
              }
            };
        }
      }
    }
    if (!editor) return;
    const chosen = item.pending ? item.choice : editor.value;
    for (const button of box.querySelectorAll(".choice"))
      button.setAttribute("aria-pressed", String(button.valueKey === chosen));
    const control = box.querySelector("input,textarea,select");
    showPageValue(
      row.canKeepBlank && pendingReviewItem(row)
        ? "保持留空"
        : control?.draftVersion != null &&
            control.draftVersion !== editor.version &&
            editor.valid === true
          ? "使用网页当前值"
          : "",
    );
    if (control && control.draftVersion == null) {
      if (control.multiple)
        for (const option of control.options)
          option.selected =
            Array.isArray(editor.value) && editor.value.includes(option.value);
      // Segmented dates expose partial masks while the user types. Native date
      // inputs accept only complete ISO dates; leave the original page untouched.
      else
        control.value =
          control.type === "date"
            ? calendarDate(editor.value)?.iso || ""
            : (editor.value ?? "");
    }
    box
      .querySelectorAll("button,input,select,textarea")
      .forEach((node) => (node.disabled = editor.disabled));
    updateShortcut(control);
  }
  // 以后所有公司都这样答 is the person's explicit, default-off choice to save
  // this row's answer for every company: a toggle with the card's own trusted
  // click handling. It goes with the row's next answer; changing it alone
  // resends the page's current answer with the choice. The page's editor
  // holds the current choice, whichever surface made it: the card shows it on
  // every render, except while a toggle made here is not yet on the page.
  function scopeChoice(item, editor) {
    if (editor && !item.scopeChoice) {
      const holder = document.createElement("div");
      holder.className = "scope-choice";
      item.append(holder);
      const button = createReviewControl(holder, "button", {
        variant: "ghost",
      });
      button.type = "button";
      button.textContent = "以后所有公司都这样答";
      button.onclick = (event) => {
        if (!event.isTrusted || button.disabled) return;
        item.globalScope = !item.globalScope;
        item.scopeToggled = true;
        button.setAttribute("aria-pressed", String(item.globalScope));
        void item.flush?.();
      };
      item.scopeChoice = button;
    }
    if (editor) {
      const held = editor.scope === "global";
      // The page shows this card's toggle: the choice is the page's again.
      if (item.scopeToggled && held === !!item.globalScope)
        item.scopeToggled = false;
      if (!item.scopeToggled) item.globalScope = held;
    }
    if (!item.scopeChoice) return;
    item.scopeChoice.setAttribute("aria-pressed", String(!!item.globalScope));
    item.scopeChoice.closest(".scope-choice").hidden = !editor;
    item.scopeChoice.disabled = !editor || !!editor.disabled || !!item.pending;
  }
  function render(data, act) {
    if (!slot) return;
    if (!data) {
      removeView();
      last = null;
      return;
    }
    last = { data, act };
    if (view?.id !== data.id) {
      removeView();
      const host = document.createElement("div");
      host.id = "jobs-ai-review";
      // HeroUI scopes theme colors to :root or a themed :host. Inside another
      // site's page nothing above this host defines them.
      if (theme) host.dataset.theme = theme;
      host.style.cssText = "display:block;width:100%;min-width:0";
      const shadow = host.attachShadow({ mode: "open" });
      // The surrounding panel or page card owns the heading, status and
      // collapse; this view lists questions and the one confirm action.
      shadow.innerHTML = `<link rel="stylesheet"><section class="review-card" aria-labelledby="review-title"><h2 id="review-title" class="visually-hidden"></h2><div id="body"><div id="list"><section class="review-group" data-group="pending" aria-labelledby="pending-heading"><h3 id="pending-heading"></h3><div class="group-items"></div></section><section class="review-group" data-group="web" aria-labelledby="web-heading"><h3 id="web-heading"></h3><ul class="web-items" aria-label="待完成项"></ul></section><details class="review-group" data-group="ready"><summary></summary><div class="group-items"></div></details></div><footer><p id="status" role="status"></p><button id="confirm" type="button" disabled>确认这些答案</button></footer></div></section>`;
      const old = shadow.querySelector("#confirm");
      old.replaceWith(
        createReviewControl(old.parentElement, "button", {
          id: "confirm",
          variant: "primary",
          fullWidth: true,
          children: old.textContent,
        }).closest("[data-review-control]"),
      );
      shadow.querySelector("link").href = stylesheetHref;
      view = { id: data.id, host, shadow, hidden: [], items: new Map(), act };
      if (slot)
        for (const node of slot.container.children) {
          view.hidden.push([node, node.style.display]);
          node.style.display = "none";
        }
      (slot?.container || document.body).append(host);
      /** @type {HTMLButtonElement} */ (
        shadow.querySelector("#confirm")
      ).onclick = (event) => {
        const button = /** @type {HTMLButtonElement} */ (
          shadow.querySelector("#confirm")
        );
        if (!event.isTrusted || button.disabled) return;
        void confirmReview(view);
      };
    }
    view.act = act;
    const { shadow, items } = view;
    const ready = shadow.querySelector('[data-group="ready"]');
    ready.querySelector("summary").onclick = (event) => {
      if (
        event.isTrusted &&
        !ready.open &&
        data.items.some((row) => row.canTranslate && !pendingReviewItem(row))
      )
        void Promise.resolve(act("translate")).catch(() => {});
    };
    shadow.querySelector("h2").textContent = data.title;
    const status = shadow.querySelector("#status");
    const progress = answerProgress(data);
    status.textContent = view.confirming
      ? "正在确认答案，请稍候…"
      : view.confirmError ||
        (view.confirmed ? "已确认，正在继续…" : data.status || progress);
    status.hidden = !status.textContent;
    const confirm = /** @type {HTMLButtonElement} */ (
      shadow.querySelector("#confirm")
    );
    confirm.disabled =
      !!view.confirming || !!view.confirmed || !data.canConfirm;
    confirm.hidden = !!progress && !view.confirmError;
    const label = confirmLabels[data.action] || "确认这些答案";
    if (confirm.textContent !== label) confirm.textContent = label;
    // Fields outside the card still hold the page; name them once, here.
    const outside = outsideIssues(data.blockers, data.items);
    releaseReviewControls(shadow.querySelector(".web-items"));
    shadow.querySelector(".web-items").replaceChildren(
      ...outside.map((issue) => {
        const entry = document.createElement("li");
        const button = createReviewControl(entry, "button", {
          variant: "ghost",
        });
        button.type = "button";
        button.classList.add("web-question");
        button.textContent = issueQuestion(issue);
        const error = document.createElement("span");
        error.className = "error";
        error.setAttribute("role", "alert");
        button.onclick = () => void locate(issue.fieldId, error);
        entry.append(
          Object.assign(document.createElement("span"), {
            className: "web-reason",
            textContent: completionIssueLabel(issue),
          }),
          error,
        );
        return entry;
      }),
    );
    for (const [id, item] of items) {
      if (!data.items.some((row) => row.id === id)) {
        releaseReviewControls(item);
        item.remove();
        items.delete(id);
      }
    }
    for (const row of data.items) {
      let item = items.get(row.id);
      if (!item) {
        const wrapper = document.createElement("div");
        wrapper.className = "review-row";
        const button = createReviewControl(wrapper, "button");
        button.type = "button";
        button.classList.add("item");
        button.innerHTML =
          '<span class="question"></span><span class="question-description"></span>' +
          '<span class="answer"></span><span class="source"></span>' +
          (showReasons ? '<span class="evidence"></span>' : "");
        const error = document.createElement("span");
        error.className = "error";
        error.id = `review-error-${row.id}`;
        error.setAttribute("role", "alert");
        const hint = document.createElement("span");
        hint.className = "web-reason input-hint";
        hint.id = `review-hint-${row.id}`;
        button.onclick = () => void locate(row.id, error);
        wrapper.append(hint, error);
        items.set(row.id, (item = wrapper));
      }
      const confirming =
        row.savedAnswerConfirmation === true && row.source === "待你确认";
      item.querySelector(".question").textContent =
        confirming && row.originalQuestion
          ? row.originalQuestion
          : row.question;
      const description = item.querySelector(".question-description");
      description.textContent = row.description || "";
      description.hidden = !row.description;
      item.querySelector(".answer").textContent = row.answer;
      item.querySelector(".draft-sources")?.remove();
      if (row.sourceUrls?.length) {
        const links = document.createElement("div");
        links.className = "draft-sources";
        for (const { href, label } of draftSources(row.sourceUrls)) {
          const link = document.createElement("a");
          link.href = href;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = label;
          links.append(link, " ");
        }
        item.querySelector(".item").after(links);
      }
      item.title = row.originalQuestion || row.question;
      const source = item.querySelector(".source");
      source.textContent = row.source;
      // A basis label only describes an answer that exists.
      source.dataset.tone = row.empty
        ? "quiet"
        : sourceTones[row.source] || "quiet";
      const answer = item.querySelector(".answer");
      answer.dataset.empty = String(!!row.empty);
      // A visible editor already shows the answer. Keep this independent of
      // the value so typing and saving never shift the confirm button.
      answer.hidden = !!row.editor && row.editor.kind !== "options";
      const evidence = item.querySelector(".evidence");
      if (evidence) {
        evidence.textContent =
          row.reason ||
          (row.evidence || [])
            .map(
              (item) =>
                item.profilePath ||
                item.noteQuote ||
                (item.savedResponse ? "本人已存回答（原题与范围匹配）" : ""),
            )
            .join(" · ");
        evidence.hidden = !evidence.textContent;
      }
      item.querySelector(".error").textContent = row.error || "";
      // A withdrawn all-companies answer the website still holds is named
      // where the person withdrew it, whether or not reasons are shown.
      item.querySelector(".input-hint").textContent = [
        row.scopeNotice,
        !showReasons &&
          (confirming || row.showReason) &&
          row.reason !== row.scopeNotice &&
          row.reason,
        row.editor?.inputType === "number" &&
          "请填写具体数字；这个字段不接受文字说明。",
      ]
        .filter(Boolean)
        .join(" ");
      editorFor(item, row);
    }
    for (const row of data.items) {
      const item = items.get(row.id),
        control = item.querySelector("input,textarea,select"),
        editing =
          item.contains(shadow.activeElement) || control?.draftVersion != null,
        // Older page scripts do not send reviewState: keep their rows visible.
        state = pendingReviewItem(row) ? "pending" : "ready",
        group = shadow.querySelector(`[data-group="${state}"] .group-items`);
      if (item.parentElement !== group && !(editing && item.isConnected))
        group.append(item);
      // A failed edit must be visible even inside the completed section.
      if ((row.error || control?.failedDraft) && item.closest("details"))
        item.closest("details").open = true;
    }
    for (const [state, label] of Object.entries({
      pending: "在这里回答",
      web: "到网页处理",
      ready: "已填",
    })) {
      const group = shadow.querySelector(`[data-group="${state}"]`),
        count = group.querySelector(".group-items,.web-items").children.length;
      group.hidden = count === 0;
      group.querySelector("h3,summary").textContent = `${label} · ${count} 项`;
    }
  }
  return Object.freeze({
    show: render,
    pending: () => !!last,
    expand() {
      if (last) render({ ...last.data, expand: true }, last.act);
    },
    attach(host, container, remove) {
      if (slot?.host === host) return;
      host.dataset.jobsOwner = chrome.runtime.id;
      const previous = slot,
        saved = last;
      removeView();
      slot = { host, container, remove };
      previous?.remove();
      if (saved) render(saved.data, saved.act);
    },
    detach(host) {
      if (slot?.host === host) {
        removeView();
        slot = null;
      }
    },
  });
}
