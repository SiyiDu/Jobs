import {
  canFillNA,
  pendingReviewItem,
  pendingScope,
  answerProgress,
  confirmLabels,
  reviewAnswer,
} from "./completion-issues.js";
import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Chip,
  Input,
  Kbd,
  ScrollShadow,
  Spinner,
  TextArea,
} from "@heroui/react";
import { EmptyState } from "@agile-avocation/ui-pro";
import { createConsoleController } from "./console-controller.js";
import { draftSources } from "./draft-sources.js";
import { calendarDate } from "./calendar-date.js";
import {
  answerable,
  queueGroup,
  queueLabels,
  nextQuickPage,
  consoleSummary,
  filterOptions,
  groupLabels,
  hasReview,
  keyIndex,
  nextQuestion,
  optionKey,
  orderPages,
  pageGroup,
  jobLabel,
  pageHost,
  pageTitle,
  pendingItems,
  reviewItems,
} from "./console-model.js";
import { QueueGroups, DeferButton } from "./panel-pages.jsx";
import { statusColors } from "./status-catalog.js";
import {
  completionIssueLabel,
  issueQuestion,
  outsideIssues,
} from "./completion-issues.js";

// Only answers someone other than the person wrote carry a visible label.
const sourceColors = {
  "AI 填写": "accent",
  "AI 补答": "accent",
  待你确认: "warning",
  提交前核对的草稿: "warning",
};
// A confirmation that submits answers only a pointer click on its button.
const pointerOnly = "手动提交请点击「确认并提交」。";
const optionLabel = (label) => ({ Yes: "是", No: "否" })[label] || label;
const same = (a, b) => a === b || (a != null && String(a) === String(b));
const itemKey = (row, item) => `${row.tabId}:${row.review?.id}:${item.id}`;
const editable = (target) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

function ChoiceEditor({ item, state, onAnswer, inputRef }) {
  const editor = item.editor;
  const [query, setQuery] = useState("");
  const many = editor.options.length > 12;
  const shown = many ? filterOptions(editor.options, query) : editor.options;
  const chosen = state.pending ? state.choice : editor.value;
  const disabled = editor.disabled || state.pending;
  return (
    <div className="console-editor">
      {many && (
        <Input
          ref={inputRef}
          variant="secondary"
          fullWidth
          aria-label="筛选选项"
          placeholder={`共 ${editor.options.length} 个选项，输入关键词筛选，Enter 选第一项`}
          value={query}
          disabled={disabled}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (!disabled && shown[0]) onAnswer(shown[0].value);
            }
          }}
        />
      )}
      <div className="console-options" role="group" aria-label="选项">
        {shown.slice(0, many ? 40 : undefined).map((option, index) => {
          const selected = same(chosen, option.value);
          return (
            <Button
              key={String(option.value)}
              className="console-option"
              size="sm"
              variant={selected ? "primary" : "secondary"}
              isDisabled={disabled}
              aria-label={
                optionLabel(option.label) + (selected ? "（当前）" : "")
              }
              onPress={() => onAnswer(option.value)}
            >
              {!many && optionKey(index) && (
                <Kbd className="console-kbd">{optionKey(index)}</Kbd>
              )}
              <span className="console-option-label">
                {optionLabel(option.label)}
              </span>
            </Button>
          );
        })}
      </div>
      {many && !shown.length && (
        <p className="console-hint">没有匹配的选项，请换个关键词。</p>
      )}
      {many && shown.length > 40 && (
        <p className="console-hint">
          还有 {shown.length - 40} 项，请继续输入筛选。
        </p>
      )}
    </div>
  );
}

function MultipleEditor({ item, state, draft, onDraft, onAnswer }) {
  const editor = item.editor;
  const [query, setQuery] = useState("");
  const picked = (
    draft?.values || (Array.isArray(editor.value) ? editor.value : [])
  ).map(String);
  const shown = filterOptions(editor.options, query);
  const disabled = editor.disabled || state.pending;
  const toggle = (value) => {
    if (disabled) return;
    onDraft({
      values: picked.includes(String(value))
        ? picked.filter((entry) => entry !== String(value))
        : [...picked, String(value)],
      version: editor.version,
    });
  };
  const submit = () => {
    if (!disabled)
      onAnswer(
        editor.options
          .map((option) => option.value)
          .filter((value) => picked.includes(String(value))),
        draft?.version ?? editor.version,
      );
  };
  useEffect(() => {
    const keydown = (event) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        editable(event.target)
      )
        return;
      const index = keyIndex(event.key);
      if (index >= 0 && editor.options.length <= 12 && shown[index]) {
        event.preventDefault();
        toggle(shown[index].value);
      } else if (
        event.key === "Enter" &&
        !(event.target instanceof Element && event.target.closest("button,a"))
      ) {
        event.preventDefault();
        submit();
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });
  return (
    <div className="console-editor">
      {editor.options.length > 12 && (
        <Input
          variant="secondary"
          fullWidth
          aria-label="筛选选项"
          placeholder="输入关键词筛选"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      <div className="console-options" role="group" aria-label="可多选">
        {shown.map((option, index) => {
          const selected = picked.includes(String(option.value));
          return (
            <Button
              key={String(option.value)}
              className="console-option"
              size="sm"
              variant={selected ? "primary" : "secondary"}
              isDisabled={disabled}
              aria-pressed={selected}
              aria-label={
                optionLabel(option.label) + (selected ? "（已选）" : "")
              }
              onPress={() => toggle(option.value)}
            >
              {editor.options.length <= 12 && optionKey(index) && (
                <Kbd className="console-kbd">{optionKey(index)}</Kbd>
              )}
              <span className="console-option-label">
                {optionLabel(option.label)}
              </span>
            </Button>
          );
        })}
      </div>
      <div className="console-row-actions">
        <Button size="sm" isDisabled={disabled} onPress={submit}>
          填入所选 {picked.length ? `（${picked.length}）` : ""}
        </Button>
      </div>
    </div>
  );
}

function TextEditor({ item, state, draft, onDraft, onAnswer, inputRef }) {
  const editor = item.editor;
  const current =
    editor.inputType === "date"
      ? calendarDate(editor.value)?.iso || ""
      : (editor.value ?? "");
  const value = draft ? draft.text : String(current);
  const disabled = editor.disabled || state.pending;
  const submit = () => {
    if (!disabled) onAnswer(value, draft?.version ?? editor.version);
  };
  const common = {
    ref: inputRef,
    variant: /** @type {const} */ ("secondary"),
    fullWidth: true,
    "aria-label": item.originalQuestion || item.question,
    value,
    disabled,
    onChange: (event) =>
      onDraft({
        text: event.target.value,
        version: editor.version,
      }),
  };
  return (
    <div className="console-editor">
      {editor.kind === "textarea" ? (
        <TextArea
          {...common}
          rows={4}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.nativeEvent.isComposing &&
              !event.repeat &&
              (event.metaKey || event.ctrlKey)
            ) {
              event.preventDefault();
              submit();
            }
          }}
        />
      ) : (
        <Input
          {...common}
          type={
            ["email", "tel", "url", "number", "date", "month"].includes(
              editor.inputType,
            )
              ? editor.inputType
              : "text"
          }
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.nativeEvent.isComposing &&
              !event.repeat
            ) {
              event.preventDefault();
              submit();
            }
          }}
        />
      )}
      <div className="console-row-actions">
        {canFillNA(item, value) && (
          <Button
            size="sm"
            variant="secondary"
            isDisabled={disabled}
            onPress={() => onAnswer("N/A", draft?.version ?? editor.version)}
          >
            N/A
          </Button>
        )}
        <Button
          size="sm"
          isDisabled={disabled || !String(value).trim()}
          onPress={submit}
        >
          填入{" "}
          <Kbd className="console-kbd">
            {editor.kind === "textarea" ? "⌘↵" : "↵"}
          </Kbd>
        </Button>
      </div>
    </div>
  );
}

function OptionsEditor({ item, state, onOptions, inputRef }) {
  const [query, setQuery] = useState("");
  const disabled = item.editor.disabled || state.pending;
  return (
    <div className="console-editor">
      <div className="console-search">
        <Input
          ref={inputRef}
          variant="secondary"
          fullWidth
          aria-label={`${item.question} 搜索选项`}
          placeholder="搜索选项，可留空"
          value={query}
          maxLength={500}
          disabled={disabled}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.nativeEvent.isComposing &&
              !disabled
            ) {
              event.preventDefault();
              onOptions(query);
            }
          }}
        />
        <Button
          size="sm"
          variant="secondary"
          isDisabled={disabled}
          isPending={state.pending}
          onPress={() => onOptions(query)}
        >
          加载选项
        </Button>
      </div>
      <p className="console-hint">读取这道题的网页选项后，由你选择答案。</p>
    </div>
  );
}

function Question({
  row,
  item,
  active,
  state,
  draft,
  global,
  onGlobal,
  onSelect,
  onDraft,
  onAnswer,
  onOptions,
  onAccept,
  onLocate,
  inputRef,
}) {
  const error = state.error || item.error;
  const editorProps = { item, state, onAnswer, inputRef };
  // An answer already on the page (AI, Profile or the person's own edit) can
  // be accepted as is; Enter does the same from the keyboard.
  const canAccept =
    item.editor?.valid &&
    pendingReviewItem(item) &&
    !draft &&
    !item.editor.disabled &&
    !state.pending;
  return (
    <li
      className="console-question"
      data-active={active || undefined}
      data-state={item.reviewState}
    >
      <button
        type="button"
        className="console-question-head"
        aria-expanded={active}
        onClick={() => onSelect(item.id)}
      >
        <span className="console-question-text">{item.question}</span>
        {item.originalQuestion && item.originalQuestion !== item.question && (
          <span className="console-question-original">
            {item.originalQuestion}
          </span>
        )}
        {item.description && (
          <span className="question-description">{item.description}</span>
        )}
      </button>
      <div className="console-answer-line">
        <span className="console-answer">{item.answer}</span>
        {state.pending ? (
          <Spinner
            size="sm"
            aria-label={state.loadingOptions ? "正在加载选项" : "正在填入"}
          />
        ) : (
          sourceColors[item.source] && (
            <Chip size="sm" variant="soft" color={sourceColors[item.source]}>
              {item.source}
            </Chip>
          )
        )}
      </div>
      {draftSources(item.sourceUrls).map(({ href, label }) => (
        <a
          key={href}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
        >
          {label}
        </a>
      ))}
      {item.reason && <p className="console-reason">{item.reason}</p>}
      {active &&
        item.editor &&
        (item.editor.kind === "options" ? (
          <OptionsEditor
            item={item}
            state={state}
            onOptions={onOptions}
            inputRef={inputRef}
          />
        ) : ["buttons", "select"].includes(item.editor.kind) ? (
          <ChoiceEditor key={item.editor.version} {...editorProps} />
        ) : item.editor.kind === "multiple" ? (
          <MultipleEditor {...editorProps} draft={draft} onDraft={onDraft} />
        ) : (
          <TextEditor {...editorProps} draft={draft} onDraft={onDraft} />
        ))}
      {active && item.editor && (
        <Checkbox
          className="console-scope"
          variant="secondary"
          isSelected={global}
          isDisabled={!!state.pending}
          onChange={onGlobal}
        >
          <Checkbox.Content>
            <Checkbox.Control>
              <Checkbox.Indicator />
            </Checkbox.Control>
            以后所有公司都这样答
          </Checkbox.Content>
        </Checkbox>
      )}
      {active && !item.editor && (
        <p className="console-hint">
          {item.id.startsWith("summary-")
            ? "这是提交前核对的草稿，确认前请通读；需要修改时到网页中改。"
            : "这一题不能在答题台作答，请到网页中处理。"}
        </p>
      )}
      {error && (
        <p className="console-error" role="alert">
          {error}
        </p>
      )}
      {active && (
        <div className="console-row-actions">
          {canAccept && (
            <Button size="sm" variant="secondary" onPress={onAccept}>
              保留网页当前答案 <Kbd className="console-kbd">↵</Kbd>
            </Button>
          )}
          {item.canKeepBlank && pendingReviewItem(item) && (
            <Button
              size="sm"
              variant="secondary"
              isDisabled={item.editor.disabled || !!state.pending}
              onPress={onAccept}
            >
              保持留空
            </Button>
          )}
          <Button size="sm" variant="ghost" onPress={() => onLocate(item.id)}>
            在网页中查看这一题
          </Button>
        </div>
      )}
    </li>
  );
}

// Typed drafts live in the console, keyed by tab, review and item, so moving
// between pages never discards an unfilled answer. The active question and the
// focus follow the person only: a refresh, another page's change or a reload
// of this page leaves both where they are.
function PageCard({
  row,
  loading,
  controller,
  autoAdvance,
  notify,
  drafts,
  setDrafts,
  focusIntent,
  onConfirmed,
  onDeferred,
}) {
  const [active, setActive] = useState(
    () => nextQuestion(row, null)?.id ?? null,
  );
  const [states, setStates] = useState({});
  const [busy, setBusy] = useState("");
  // 以后所有公司都这样答 ticked or cleared here and not yet sent, by item.
  const [global, setGlobal] = useState({});
  // Counts the person's own moves; only those focus the active question.
  const [focusTick, setFocusTick] = useState(0);
  const inputRef = useRef(null);
  const answering = useRef(new Set());
  const confirming = useRef(false);
  const cardRef = useRef(null);
  const items = reviewItems(row);
  const pending = pendingItems(row);
  const settled = items.filter((item) => !pendingReviewItem(item));
  const editablePending = pending.filter(answerable);
  const group = pageGroup(row);
  const queue = queueGroup(row);
  const data = row.review?.data;
  const progress = answerProgress(data);
  // The next step submits the application: only a pointer click confirms it.
  const submit = data?.action === "submit";
  const keyAnswers = data?.keyAnswers || [];
  const job = jobLabel(row);
  const outside = data ? outsideIssues(data.blockers, items) : [];
  const left = pending.length + outside.length;
  const choose = (id) => {
    setActive(id);
    setFocusTick((tick) => tick + 1);
  };
  // The active question stays while it exists, answered or not. Only when it
  // is gone, or none is active, does the first open question take its place,
  // without taking the focus.
  useEffect(() => {
    if (active != null && items.some((item) => item.id === active)) return;
    const next = nextQuestion(row, null)?.id ?? null;
    if (next !== active) setActive(next);
  }, [row.tabId, row.review?.id, items.map((item) => item.id).join("\n")]);
  useEffect(() => {
    setStates({});
  }, [row.review?.id]);
  // The person opened this page (page list, [ ], their own confirmation).
  useEffect(() => {
    if (!focusIntent.current) return;
    focusIntent.current = false;
    setFocusTick((tick) => tick + 1);
  }, []);
  useEffect(() => {
    if (!focusTick) return;
    cardRef.current
      ?.querySelector('[data-active="true"]')
      ?.scrollIntoView({ block: "nearest" });
    inputRef.current?.focus?.();
  }, [focusTick]);
  // 以后所有公司都这样答 is the page's choice for an answer, whichever surface
  // made it. A tick here overrides it only until it is sent or the page shows
  // the same choice, so a choice withdrawn elsewhere is never resent.
  const chosenGlobal = (item) =>
    global[itemKey(row, item)] ?? item.editor?.scope === "global";
  const scopePending = (item) =>
    pendingScope(item.editor, global[itemKey(row, item)]);
  const dropGlobal = (keys) =>
    setGlobal((current) => {
      if (!keys.some((key) => key in current)) return current;
      const next = { ...current };
      for (const key of keys) delete next[key];
      return next;
    });
  useEffect(() => {
    const shown = Object.keys(global).filter((key) => {
      const item = items.find((entry) => itemKey(row, entry) === key);
      return !item || global[key] === (item.editor?.scope === "global");
    });
    if (shown.length) dropGlobal(shown);
  });
  const patch = (key, value) =>
    setStates((current) => ({
      ...current,
      [key]: { ...current[key], ...value },
    }));
  async function answer(
    item,
    value,
    {
      version = item.editor.version,
      accept = false,
      scopeOnly = false,
      advance = true,
    } = {},
  ) {
    const key = itemKey(row, item);
    if (loading || answering.current.has(key) || item.editor.disabled)
      return false;
    const previousFocus = document.activeElement;
    answering.current.add(key);
    patch(key, { pending: true, error: "", choice: value });
    const result = await controller.act(
      row,
      "answer",
      item.id,
      reviewAnswer(item, value, version, {
        acceptCurrent: accept,
        globalScope: chosenGlobal(item),
        scopeOnly,
        data,
        advance,
        hasDraft: (other) => drafts[itemKey(row, other)] || scopePending(other),
      }),
    );
    answering.current.delete(key);
    if (result?.ok) {
      patch(key, { pending: false, error: "" });
      setDrafts((current) => {
        const next = { ...current };
        delete next[key];
        return next;
      });
      // Sent: the page holds the 以后所有公司都这样答 choice from now on.
      dropGlobal([key]);
      // A withdrawn all-companies answer the website still holds.
      if (result.notice) notify(result.notice);
      if (
        autoAdvance &&
        advance &&
        (document.activeElement === previousFocus ||
          !editable(document.activeElement))
      )
        choose(nextQuestion(row, item.id)?.id ?? null);
      return true;
    }
    patch(key, {
      pending: false,
      error: result?.error || "填入失败，请重试。",
    });
    // Keep the version the draft was written against. Only a new edit after
    // reading the updated page may adopt the new version.
    return false;
  }
  async function loadOptions(item, query) {
    const key = itemKey(row, item);
    if (loading || answering.current.has(key) || item.editor.disabled) return;
    answering.current.add(key);
    patch(key, { pending: true, loadingOptions: true, error: "" });
    try {
      const result = await controller.act(row, "options", item.id, {
        query,
        version: item.editor.version,
      });
      patch(key, { error: result?.error || "" });
    } finally {
      answering.current.delete(key);
      patch(key, { pending: false, loadingOptions: false });
    }
  }
  // The page is told the step the person saw and whether a key sent it; it
  // refuses a step that changed since and any key-sent submit.
  async function confirm({ keyboard = false } = {}) {
    if (loading) {
      notify("页面正在加载，请稍候再确认。", true);
      return;
    }
    if (confirming.current || answering.current.size) return;
    confirming.current = true;
    setBusy("confirm");
    try {
      // Typed answers that were not yet filled land before confirmation.
      for (const item of items) {
        const draft = drafts[itemKey(row, item)];
        if (!item.editor || (!draft && !scopePending(item))) continue;
        const ok = await answer(
          item,
          draft ? (draft.values ?? draft.text) : item.editor.value,
          { version: draft?.version, scopeOnly: !draft, advance: false },
        );
        if (!ok) return;
      }
      const result = await controller.act(row, "confirm", undefined, {
        action: data?.action || "fill",
        keyboard,
      });
      if (result?.ok) {
        notify(`已确认「${pageTitle(row)}」，网页继续处理。`);
        onConfirmed(row.tabId);
      } else
        notify(
          result?.added > 0
            ? `网页新出现 ${result.added} 道题，请先作答。`
            : result?.error ||
                data?.status ||
                "未能确认，请查看提示或跳到网页检查。",
          true,
        );
    } finally {
      confirming.current = false;
      setBusy("");
    }
  }
  async function prepare() {
    if (loading) return;
    setBusy("prepare");
    try {
      const result = await controller.prepare(row);
      if (result?.error) notify(result.error, true);
    } finally {
      setBusy("");
    }
  }
  const locate = (itemId) =>
    void controller.focus(row, itemId).then((result) => {
      if (result?.error || result?.data?.error)
        notify(result.error || result.data.error, true);
    });
  // Keyboard: digits choose, Enter keeps the current answer or confirms the
  // page (never a submit), J/K move between questions, G opens the question
  // on its page. The listener is replaced with the render it belongs to, so a
  // key right after an update acts on what the card shows.
  useLayoutEffect(() => {
    const keydown = (event) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      if (editable(event.target)) {
        if (event.key === "Escape") event.target.blur();
        return;
      }
      const item = items.find((entry) => entry.id === active);
      if (
        loading ||
        busy ||
        (item && answering.current.has(itemKey(row, item)))
      )
        return;
      const index = keyIndex(event.key);
      const shortcuts =
        ["buttons", "select"].includes(item?.editor?.kind) &&
        item.editor.options.length <= 12;
      if (index >= 0 && shortcuts && answerable(item)) {
        const option = item.editor.options[index];
        if (!option) return;
        event.preventDefault();
        void answer(item, option.value);
      } else if (event.key === "Enter") {
        // A focused button answers Enter itself.
        if (event.target instanceof Element && event.target.closest("button,a"))
          return;
        if (
          answerable(item) &&
          item.editor.valid &&
          item.editor.kind !== "multiple" &&
          pendingReviewItem(item) &&
          !drafts[itemKey(row, item)]
        ) {
          event.preventDefault();
          void answer(item, item.editor.value, { accept: true });
        } else if (!editablePending.length && data?.canConfirm) {
          event.preventDefault();
          if (submit) notify(pointerOnly);
          else void confirm({ keyboard: true });
        }
      } else if (["j", "ArrowDown"].includes(event.key)) {
        event.preventDefault();
        choose(nextQuestion(row, active)?.id ?? active);
      } else if (["k", "ArrowUp"].includes(event.key)) {
        event.preventDefault();
        const list = pending;
        const at = list.findIndex((entry) => entry.id === active);
        if (list.length) choose(list[(at - 1 + list.length) % list.length].id);
      } else if (event.key === "g") {
        event.preventDefault();
        locate(active);
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });
  const renderQuestion = (item) => {
    const key = itemKey(row, item);
    return (
      <Question
        key={item.id}
        row={row}
        item={item}
        active={item.id === active}
        state={states[key] || {}}
        draft={drafts[key]}
        global={chosenGlobal(item)}
        inputRef={item.id === active ? inputRef : undefined}
        onGlobal={(value) =>
          setGlobal((current) => ({ ...current, [key]: value }))
        }
        onSelect={(id) => choose(id === active ? null : id)}
        onDraft={(draft) =>
          setDrafts((current) => ({ ...current, [key]: draft }))
        }
        onAnswer={(value, version) =>
          void answer(item, value, version === undefined ? {} : { version })
        }
        onOptions={(query) => void loadOptions(item, query)}
        onAccept={() => void answer(item, item.editor.value, { accept: true })}
        onLocate={locate}
      />
    );
  };
  return (
    <Card ref={cardRef} className="console-card">
      <Card.Header className="console-card-header">
        <div className="console-card-title">
          <Card.Title>{pageTitle(row)}</Card.Title>
          <Card.Description>
            {job.company || pageHost(row.url)}
            {row.profileName ? ` · Profile：${row.profileName}` : ""}
          </Card.Description>
        </div>
        <div className="console-card-tools">
          <Chip
            size="sm"
            variant="soft"
            color={queue === "agent" ? "accent" : statusColors[group]}
          >
            {queue === "agent" || queue === "deferred"
              ? queueLabels[queue]
              : groupLabels[group]}
          </Chip>
          <DeferButton
            row={row}
            disabled={loading || !!busy}
            onDeferred={onDeferred}
          />
          <Button size="sm" variant="secondary" onPress={() => locate(active)}>
            跳到网页 <Kbd className="console-kbd">G</Kbd>
          </Button>
        </div>
      </Card.Header>
      <Card.Content className="console-card-body">
        <p className="console-status" role="status">
          {loading
            ? "页面正在加载…"
            : data
              ? data.status || (left ? `还差 ${left} 项` : "已答完，确认后继续")
              : row.status?.text || "正在读取页面状态…"}
        </p>
        {hasReview(row) && !data && !loading && (
          <p className="console-hint">
            这一页有待确认的答案，但暂时读不到内容。页面可能正在重新加载，稍后会自动刷新，或跳到网页查看。
          </p>
        )}
        {!hasReview(row) &&
          row.status?.canFill &&
          !["working", "submitted"].includes(group) && (
            <div className="console-row-actions">
              <Button
                size="sm"
                variant="secondary"
                isPending={busy === "prepare"}
                onPress={() => void prepare()}
              >
                准备本页回答
              </Button>
            </div>
          )}
        {pending.length > 0 && (
          <section aria-label="在这里回答">
            <h3 className="console-group-title">
              在这里回答 · {pending.length} 项
            </h3>
            <ol className="console-questions">{pending.map(renderQuestion)}</ol>
          </section>
        )}
        {outside.length > 0 && (
          <section aria-label="到网页处理">
            <h3 className="console-group-title">
              到网页处理 · {outside.length} 项
            </h3>
            <ul className="console-web" aria-label="待完成项">
              {outside.map((issue) => (
                <li key={issue.fieldId}>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="web-question"
                    onPress={() => locate(issue.fieldId)}
                  >
                    {issueQuestion(issue)}
                  </Button>
                  <span className="console-hint">
                    {completionIssueLabel(issue)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {settled.length > 0 && (
          <details
            className="console-settled"
            // An answered question the person stays on remains in view.
            open={settled.some((item) => item.id === active) || undefined}
          >
            <summary
              onClick={(event) => {
                if (
                  !(
                    /** @type {HTMLDetailsElement} */ (
                      event.currentTarget.parentElement
                    ).open
                  ) &&
                  settled.some((item) => item.canTranslate)
                )
                  void controller.act(row, "translate").catch(() => {});
              }}
            >
              已填 · {settled.length} 项
            </summary>
            <ol className="console-questions">{settled.map(renderQuestion)}</ol>
          </details>
        )}
      </Card.Content>
      {data && (
        <Card.Footer className="console-card-footer">
          {keyAnswers.length > 0 && (
            <section className="console-key-answers" aria-label="关键答案">
              <h3 className="console-group-title">关键答案</h3>
              <ul>
                {keyAnswers.map((entry, index) => (
                  <li key={`${entry.fieldId}:${index}`}>
                    <span className="console-key-question">
                      {entry.question}
                    </span>
                    <span aria-hidden="true">→</span>
                    <span className="console-answer">{entry.answer}</span>
                    {entry.source && (
                      <span className="console-key-source">
                        · {entry.source}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {submit && (
            <dl className="console-submit-facts" aria-label="将要提交">
              <div>
                <dt>公司</dt>
                <dd>{job.company || pageHost(row.url) || "未知"}</dd>
              </div>
              <div>
                <dt>岗位</dt>
                <dd>{job.title}</dd>
              </div>
              <div>
                <dt>Profile</dt>
                <dd>{row.profileName || "未知"}</dd>
              </div>
            </dl>
          )}
          {!progress && (
            <Button
              fullWidth
              isDisabled={
                !data.canConfirm ||
                !!busy ||
                Object.values(states).some((state) => state.pending)
              }
              isPending={busy === "confirm"}
              onPress={(event) => {
                // A key press on the button never submits; a click does.
                const keyboard = event.pointerType === "keyboard";
                if (submit && keyboard) notify(pointerOnly);
                else void confirm({ keyboard });
              }}
            >
              {confirmLabels[data.action] || "确认这些答案"}
              {editablePending.length
                ? `（还有 ${editablePending.length} 项待答）`
                : ""}
            </Button>
          )}
          <p className="console-hint">
            {progress ||
              (submit
                ? `${editablePending.length || outside.length ? "可以先确认已答部分。" : "全部答完。"}手动提交请点击「确认并提交」。`
                : editablePending.length || outside.length
                  ? "可以先确认已答部分；仍有缺项时网页会停下。"
                  : "全部答完。按 Enter 确认，网页随后按你的设置继续。")}
          </p>
        </Card.Footer>
      )}
    </Card>
  );
}

function PageList({ rows, selected, onSelect }) {
  return (
    <nav className="console-list" aria-label="投递页面">
      <ScrollShadow className="console-list-scroll" size={24} hideScrollBar>
        <QueueGroups rows={rows}>
          {(row) => {
            const count = row.pendingCount ?? pendingItems(row).length;
            const hint = row.issue || row.status?.text;
            return (
              <button
                key={row.tabId}
                type="button"
                className="console-list-item"
                aria-current={row.tabId === selected ? "true" : undefined}
                onClick={() => onSelect(row.tabId)}
              >
                <span className="console-list-title">{pageTitle(row)}</span>
                <span className="console-list-meta">
                  {jobLabel(row).company || pageHost(row.url)}
                  {count ? ` · ${count} 题` : ""}
                </span>
                {hint &&
                  (!hasReview(row) ||
                    queueGroup(row) === "check" ||
                    row.deferred) && (
                    <span className="console-list-status">{hint}</span>
                  )}
              </button>
            );
          }}
        </QueueGroups>
      </ScrollShadow>
    </nav>
  );
}

function readPreference() {
  try {
    return localStorage.getItem("jobsConsoleAutoAdvance") !== "false";
  } catch {
    return true;
  }
}

export function ConsoleApp() {
  const [state, setState] = useState({
    rows: [],
    loaded: false,
    error: "",
    removed: [],
  });
  const [selected, setSelected] = useState(null);
  const [autoAdvance, setAutoAdvance] = useState(readPreference);
  const [notice, setNotice] = useState(null);
  const [preparing, setPreparing] = useState(false);
  const [drafts, setDrafts] = useState({});
  // Set when the person opens another page; that page focuses its question.
  const focusIntent = useRef(false);
  // The selected page as last seen, shown while a reload clears its records.
  const lastRow = useRef(null);
  const controller = useMemo(
    () => createConsoleController(chrome, (next) => setState(next)),
    [],
  );
  useEffect(() => {
    void controller.start();
    return () => controller.dispose();
  }, [controller]);
  const { rows } = state;
  const removed = state.removed || [];
  // The selected page stays while its tab is open, also while a reload
  // briefly clears its records. Only a closed tab (or none selected yet)
  // lets the console choose.
  useEffect(() => {
    if (!state.loaded) return;
    if (selected != null && !removed.includes(selected)) return;
    const next = nextQuickPage(rows, selected)?.tabId ?? null;
    if (next !== selected) setSelected(next);
  }, [rows, state.loaded]);
  useEffect(() => {
    if (!state.loaded) return;
    setDrafts((current) => {
      const next = Object.fromEntries(
        Object.entries(current).filter(([key]) => {
          const tabId = Number(key.split(":")[0]);
          const row = rows.find((entry) => entry.tabId === tabId);
          // A reloading page keeps the person's typing; a closed one drops it.
          if (!row) return !removed.includes(tabId);
          return row.review
            ? key.startsWith(`${tabId}:${row.review.id}:`)
            : row.reviewPending;
        }),
      );
      return Object.keys(next).length === Object.keys(current).length
        ? current
        : next;
    });
  }, [rows, state.loaded]);
  useEffect(() => {
    const summary = consoleSummary(rows);
    document.title = summary.questions
      ? `(${summary.questions}) 答题台 · jobs`
      : "答题台 · jobs";
  }, [rows]);
  const noticeTimer = useRef(null);
  const notify = (text, error = false) => {
    setNotice({ text, error });
    clearTimeout(noticeTimer.current);
    // Confirmations fade; errors stay until the next notice.
    if (!error) noticeTimer.current = setTimeout(() => setNotice(null), 6000);
  };
  const open = (tabId) => {
    if (tabId === selected) return;
    focusIntent.current = true;
    setSelected(tabId);
  };
  const quick = orderPages(rows).filter((row) => queueGroup(row) === "quick");
  const live = rows.find((entry) => entry.tabId === selected) || null;
  useEffect(() => {
    if (live) lastRow.current = live;
  });
  const row =
    live || (lastRow.current?.tabId === selected ? lastRow.current : null);
  const summary = consoleSummary(rows);
  const candidates = rows.filter(
    (entry) =>
      entry.status?.canFill &&
      queueGroup(entry) === "quick" &&
      /^(complete-required|stopped-)/.test(entry.status.phase || ""),
  );
  async function prepareAll() {
    setPreparing(true);
    try {
      const results = await Promise.all(
        candidates.map((entry) => controller.prepare(entry)),
      );
      const failed = results.filter((result) => result?.error).length;
      notify(
        failed
          ? `已为 ${candidates.length - failed} 页准备回答，${failed} 页未能开始。`
          : `已为 ${candidates.length} 页准备回答。`,
        failed > 0,
      );
    } finally {
      setPreparing(false);
    }
  }
  // [ and ] move between pages that still need the person.
  useEffect(() => {
    const keydown = (event) => {
      if (
        event.isComposing ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        editable(event.target)
      )
        return;
      if (!["[", "]"].includes(event.key) || !quick.length) return;
      event.preventDefault();
      const at = quick.findIndex((entry) => entry.tabId === selected);
      const step = event.key === "]" ? 1 : -1;
      open(quick[at < 0 ? 0 : (at + step + quick.length) % quick.length].tabId);
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });
  return (
    <main className="console">
      <header className="console-header">
        <div className="console-brand">
          <strong>jobs</strong>
          <span>答题台</span>
        </div>
        <div className="console-summary" aria-live="polite">
          <Chip color={summary.quick ? "accent" : "default"} variant="soft">
            {`快速处理 ${summary.quick} 页`}
            {summary.check ? ` · 需要排查 ${summary.check} 页` : ""}
            {summary.questions ? ` · 待答 ${summary.questions} 题` : ""}
          </Chip>
        </div>
        <div className="console-header-actions">
          {candidates.length > 0 && (
            <Button
              size="sm"
              variant="secondary"
              isPending={preparing}
              onPress={() => void prepareAll()}
            >
              为 {candidates.length} 页准备回答
            </Button>
          )}
          <Button
            size="sm"
            variant={autoAdvance ? "secondary" : "ghost"}
            onPress={() => {
              setAutoAdvance((value) => {
                try {
                  localStorage.setItem(
                    "jobsConsoleAutoAdvance",
                    String(!value),
                  );
                } catch {}
                return !value;
              });
            }}
          >
            {autoAdvance ? "自动下一题：开" : "自动下一题：关"}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onPress={() => void controller.refresh()}
          >
            刷新
          </Button>
        </div>
      </header>
      {notice && (
        <Alert
          className="console-notice"
          status={notice.error ? "danger" : "accent"}
          role={notice.error ? "alert" : "status"}
          data-error={notice.error || undefined}
        >
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{notice.text}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}
      {state.error && (
        <Alert
          className="console-notice"
          status="danger"
          role="alert"
          data-error="true"
        >
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{state.error}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}
      {!state.loaded ? (
        <div className="console-loading">
          <Spinner aria-label="正在读取" />
        </div>
      ) : !rows.length && !row ? (
        <EmptyState className="console-empty">
          <EmptyState.Header>
            <EmptyState.Title>还没有打开的投递页面</EmptyState.Title>
            <EmptyState.Description>
              打开岗位申请页后，这里会按页面列出需要你回答的问题；答完一页会自动进入下一页。
            </EmptyState.Description>
          </EmptyState.Header>
        </EmptyState>
      ) : (
        <div className="console-layout">
          <PageList rows={rows} selected={selected} onSelect={open} />
          <section className="console-main" aria-label="当前页面">
            {row ? (
              <PageCard
                key={row.tabId}
                row={row}
                loading={!live}
                controller={controller}
                autoAdvance={autoAdvance}
                notify={notify}
                drafts={drafts}
                setDrafts={setDrafts}
                focusIntent={focusIntent}
                onDeferred={(next) => {
                  if (next) open(next.tabId);
                  else notify("已搁置，暂无其他可快速处理的页面");
                }}
                onConfirmed={(tabId) => {
                  const next = nextQuickPage(rows, tabId);
                  if (next) open(next.tabId);
                }}
              />
            ) : selected != null ? (
              <p className="console-status" role="status">
                页面正在加载…
              </p>
            ) : (
              <p className="console-hint">选择左侧的页面。</p>
            )}
            <details className="console-keys">
              <summary>快捷键</summary>
              <p>
                <Kbd>1</Kbd>–<Kbd>9</Kbd> 选择 · <Kbd>↵</Kbd>{" "}
                保留当前答案或确认本页（提交只能用鼠标点击） · <Kbd>J</Kbd>/
                <Kbd>K</Kbd> 上下题 · <Kbd>[</Kbd>/<Kbd>]</Kbd> 上下页 ·{" "}
                <Kbd>G</Kbd> 跳到网页 · <Kbd>⌥⇧J</Kbd> 从任意页面回到答题台
              </p>
            </details>
          </section>
        </div>
      )}
    </main>
  );
}

if (typeof document !== "undefined" && document.getElementById("root"))
  createRoot(document.getElementById("root")).render(<ConsoleApp />);
