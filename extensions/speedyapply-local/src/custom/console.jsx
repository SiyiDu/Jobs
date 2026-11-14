import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  Button,
  Card,
  Checkbox,
  Chip,
  Input,
  Kbd,
  Spinner,
  TextArea,
} from "@heroui/react";
import { createConsoleController } from "./console-controller.js";
import { calendarDate } from "./calendar-date.js";
import {
  answerItems,
  buildQueue,
  consoleSummary,
  createQueueMemory,
  deferItem,
  filterOptions,
  forgetTabs,
  hasReview,
  isArmed,
  itemChange,
  keyIndex,
  nextItem,
  observeRows,
  optionKey,
  pageGroup,
  pageHost,
  pageProgress,
  pageTitle,
  preparationKey,
  progressColors,
  reviewItems,
  shouldPrepare,
  snapshotItem,
} from "./console-model.js";
import { completionIssueLabels } from "./completion-issues.js";
import { stableStringify } from "./stable-value.js";

// The answer console shows one thing at a time: a question, something only the
// website can settle, or a page's confirmation. It never changes the item or
// the focus by itself; only the person's own completion, explicit navigation
// or a closed tab moves on. A change under the person is said, never skipped.
const sourceColors = {
  "AI 填写": "accent",
  "AI 补答": "accent",
  待你确认: "warning",
  提交前核对的草稿: "warning",
  已手动修改: "warning",
};
const PREPARED = "jobsConsolePrepared";
const confirmLabels = {
  fill: "确认答案",
  next: "确认并进入下一页",
  submit: "确认并提交",
};
const optionLabel = (label) => ({ Yes: "是", No: "否" })[label] || label;
const same = (a, b) => a === b || (a != null && String(a) === String(b));
const draftKey = (item) => `${item.tabId}:${item.reviewId}:${item.itemId}`;
const editable = (target) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
// Digits and Enter wait until the current item has been shown for a moment.
const ArmContext = createContext(() => true);

function ChoiceEditor({ entry, state, onAnswer, inputRef }) {
  const editor = entry.editor;
  const armed = useContext(ArmContext);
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
          variant="primary"
          fullWidth
          aria-label="筛选选项"
          placeholder={`共 ${editor.options.length} 个选项，输入关键词筛选，Enter 选第一项`}
          value={query}
          disabled={disabled}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (!disabled && shown[0] && armed())
                onAnswer(
                  shown[0].value,
                  undefined,
                  optionLabel(shown[0].label),
                );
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
              onPress={() =>
                onAnswer(option.value, undefined, optionLabel(option.label))
              }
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

function MultipleEditor({ entry, state, draft, onDraft, onAnswer, blocked }) {
  const editor = entry.editor;
  const armed = useContext(ArmContext);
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
    if (disabled) return;
    const chosen = editor.options.filter((option) =>
      picked.includes(String(option.value)),
    );
    onAnswer(
      chosen.map((option) => option.value),
      draft?.version ?? editor.version,
      chosen.map((option) => optionLabel(option.label)).join("、"),
    );
  };
  useEffect(() => {
    const keydown = (event) => {
      if (
        blocked ||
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
      const enter =
        event.key === "Enter" &&
        !(event.target instanceof Element && event.target.closest("button,a"));
      if (!(index >= 0 && editor.options.length <= 12) && !enter) return;
      event.preventDefault();
      if (!armed()) return;
      if (index >= 0) {
        if (shown[index]) toggle(shown[index].value);
      } else submit();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });
  return (
    <div className="console-editor">
      {editor.options.length > 12 && (
        <Input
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

function TextEditor({ entry, state, draft, onDraft, onAnswer, inputRef }) {
  const editor = entry.editor;
  const armed = useContext(ArmContext);
  const current =
    editor.inputType === "date"
      ? calendarDate(editor.value)?.iso || ""
      : (editor.value ?? "");
  const value = draft ? draft.text : String(current);
  const disabled = editor.disabled || state.pending;
  const submit = () => {
    if (!disabled) onAnswer(value, draft?.version ?? editor.version, value);
  };
  const common = {
    ref: inputRef,
    variant: "primary",
    fullWidth: true,
    "aria-label": entry.originalQuestion || entry.question,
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
              if (armed()) submit();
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
              if (armed()) submit();
            }
          }}
        />
      )}
      <div className="console-row-actions">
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

function OptionsEditor({ entry, state, onOptions, inputRef }) {
  const [query, setQuery] = useState("");
  const disabled = entry.editor.disabled || state.pending;
  return (
    <div className="console-editor">
      <Input
        ref={inputRef}
        aria-label={`${entry.question} 搜索选项`}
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
      <p className="console-hint">读取这道题的网页选项后，由你选择答案。</p>
    </div>
  );
}

function SourceChip({ source }) {
  if (!source) return null;
  return (
    <Chip size="sm" variant="soft" color={sourceColors[source] || "default"}>
      {source}
    </Chip>
  );
}

function itemLabel(item) {
  if (item.kind === "answer") return `本页第 ${item.n}/${item.m} 题`;
  if (item.kind === "confirm") return item.submit ? "确认并提交" : "确认本页";
  return "去网页处理";
}

// The current item. Its row and item are the live ones, or the last ones seen
// while the page reloads or after the item changed under the person.
function ItemCard({
  item,
  row,
  loading,
  change,
  controller,
  notify,
  drafts,
  setDrafts,
  global,
  setGlobal,
  readDrafts,
  markRead,
  busy,
  focusIntent,
  actions,
}) {
  const [states, setStates] = useState({});
  const [pending, setPending] = useState("");
  const armed = useContext(ArmContext);
  const cardRef = useRef(null);
  const inputRef = useRef(null);
  const mounted = useRef(true);
  const answering = useRef(false);
  const confirming = useRef(false);
  useEffect(() => {
    mounted.current = true;
    if (focusIntent.current) {
      focusIntent.current = false;
      (inputRef.current || cardRef.current)?.focus?.();
    }
    return () => {
      mounted.current = false;
    };
  }, []);
  const data = row?.review?.data;
  const entry =
    item.kind === "answer"
      ? reviewItems(row).find((value) => value.id === item.itemId) || null
      : null;
  const key = draftKey(item);
  const state = states[key] || {};
  const blocked = !!loading || !!change;
  const patch = (value) =>
    mounted.current &&
    setStates((current) => ({
      ...current,
      [key]: { ...current[key], ...value },
    }));
  // 以后所有公司都这样答 is the page's choice for this answer, whichever
  // surface made it. A tick made here overrides it only until it is sent or
  // the page shows the same choice; then the page's choice shows again, so
  // a choice withdrawn elsewhere is never resent from here.
  const pageGlobal = entry?.editor?.scope === "global";
  const local = global[item.key];
  const chosenGlobal = local ?? pageGlobal;
  const scope = chosenGlobal ? { scope: "global" } : {};
  const dropLocal = () =>
    setGlobal((current) => {
      if (!(item.key in current)) return current;
      const next = { ...current };
      delete next[item.key];
      return next;
    });
  useEffect(() => {
    if (local !== undefined && local === pageGlobal) dropLocal();
  }, [local, pageGlobal]);
  async function answer(
    value,
    { version = entry?.editor?.version, accept = false, label = "" } = {},
  ) {
    if (
      !entry?.editor ||
      entry.editor.disabled ||
      blocked ||
      answering.current ||
      confirming.current
    )
      return false;
    answering.current = true;
    busy.current++;
    patch({ pending: true, error: "", choice: value });
    try {
      const result = await controller.act(row, "answer", entry.id, {
        value,
        version,
        ...(accept ? { acceptCurrent: true } : {}),
        ...scope,
      });
      if (result?.ok) {
        patch({ pending: false, error: "" });
        setDrafts((current) => {
          const next = { ...current };
          delete next[key];
          return next;
        });
        // Sent: the page holds the choice from now on.
        dropLocal();
        // What the page says before the console moves on: a withdrawn
        // all-companies answer the website still holds.
        if (result.notice) notify(result.notice);
        actions.answered(item, label || String(value ?? ""));
        return true;
      }
      patch({ pending: false, error: result?.error || "填入失败，请重试。" });
      // Keep the version the draft was written against; only a new edit
      // after reading the updated page may adopt the new version.
      actions.resnapshot();
      return false;
    } finally {
      answering.current = false;
      busy.current--;
    }
  }
  async function loadOptions(query) {
    if (!entry?.editor || blocked || answering.current) return;
    answering.current = true;
    busy.current++;
    patch({ pending: true, loadingOptions: true, error: "" });
    try {
      const result = await controller.act(row, "options", entry.id, {
        query,
        version: entry.editor.version,
      });
      patch({ error: result?.error || "" });
      actions.resnapshot();
    } finally {
      answering.current = false;
      busy.current--;
      patch({ pending: false, loadingOptions: false });
    }
  }
  // Confirming never writes typed text the person left in another question
  // (unsent drafts stay drafts, listed on the card). The page is told which
  // step the person saw, so a confirmation shown before the page adopted a
  // submit cannot submit, and a key press never confirms a submit.
  async function confirm({ keyboard = false } = {}) {
    if (confirming.current || answering.current || blocked) return;
    if ((item.submit && open.length) || unread) return;
    confirming.current = true;
    busy.current++;
    setPending("confirm");
    try {
      const result = await controller.act(row, "confirm", undefined, {
        action: item.action || "fill",
        ...(keyboard ? { keyboard: true } : {}),
      });
      if (result?.ok) actions.confirmed(item);
      else if (result?.added > 0) actions.added(result.added);
      else {
        notify(
          result?.error ||
            data?.status ||
            "未能确认，请查看提示或跳到网页检查。",
          true,
        );
        actions.resnapshot();
      }
    } finally {
      confirming.current = false;
      busy.current--;
      if (mounted.current) setPending("");
    }
  }
  async function prepare() {
    setPending("prepare");
    try {
      const result = await controller.prepare(row);
      if (result?.error) notify(result.error, true);
    } finally {
      if (mounted.current) setPending("");
    }
  }
  const locate = () =>
    void controller
      .focus(
        row,
        item.kind === "answer" || (item.kind === "web" && item.itemId)
          ? item.itemId
          : item.kind === "web"
            ? item.fieldId
            : undefined,
      )
      .then((result) => {
        if (result?.error || result?.data?.error)
          notify(result.error || result.data.error, true);
      });
  const open = item.kind === "confirm" ? item.open : [];
  const openAnswers =
    item.kind === "confirm"
      ? open.filter((value) => value.startsWith("answer:"))
      : [];
  // The read mark names the drafts it was given for; a replaced list is unread.
  const readKey =
    item.kind === "confirm"
      ? `${item.key}:${stableStringify(
          reviewItems(row)
            .filter((value) => item.drafts.includes(value.id))
            .map((value) => [value.id, value.question, value.answer]),
        )}`
      : "";
  const unread =
    item.kind === "confirm" && item.drafts.length > 0 && !readDrafts[readKey];
  const canConfirm =
    !!data?.canConfirm && !pending && !blocked && !answering.current;
  // Enter confirms only a page whose next step does not submit, after every
  // question here was answered and every draft was read.
  function enterConfirm() {
    // Enter leads to the questions still waiting here, never back to the
    // ones the person put off with 稍后处理.
    if (openAnswers.some((key) => !item.deferred.includes(key))) {
      actions.toPage(item.tabId);
      return;
    }
    if (item.submit) {
      notify("提交只能用鼠标点击「确认并提交」。");
      return;
    }
    if (openAnswers.length) {
      notify(
        "这一页剩下的题已稍后处理：按 ← 回到题目，或点「稍后处理」先处理别的页面。",
      );
      return;
    }
    if (open.length) {
      notify(`这一页还有 ${open.length} 项要在网页处理。`);
      return;
    }
    if (unread) {
      notify("请先读完草稿，再点「我已读完草稿」。");
      return;
    }
    if (canConfirm) void confirm({ keyboard: true });
  }
  // Keys act on what the card shows: the listener is replaced with the DOM
  // it belongs to, so a key pressed right after an update (a replaced draft
  // list, a new step) never reaches the previous render's checks.
  useLayoutEffect(() => {
    const keydown = (event) => {
      if (
        event.isComposing ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      const enter = event.key === "Enter";
      // A focused button or link answers Enter itself.
      const control =
        event.target instanceof Element && !!event.target.closest("button,a");
      // A change notice is acknowledged with Enter, wherever the focus is.
      if (change && enter && !control) {
        event.preventDefault();
        if (armed()) actions.acknowledge();
        return;
      }
      if (event.defaultPrevented) return;
      if (editable(event.target)) {
        if (event.key === "Escape") event.target.blur();
        return;
      }
      if (event.code === "KeyG" || event.key === "g" || event.key === "G") {
        event.preventDefault();
        locate();
        return;
      }
      const index = keyIndex(event.key);
      if (index < 0 && !enter) return;
      if ((enter && control) || entry?.editor?.kind === "multiple") return;
      event.preventDefault();
      if (!armed() || change) return;
      if (loading || pending || answering.current || confirming.current) return;
      if (item.kind === "answer") {
        const editor = entry?.editor;
        if (!editor || editor.disabled) return;
        if (index >= 0) {
          const option =
            ["buttons", "select"].includes(editor.kind) &&
            editor.options.length <= 12
              ? editor.options[index]
              : null;
          if (option)
            void answer(option.value, { label: optionLabel(option.label) });
        } else if (
          (editor.valid || entry.canKeepBlank) &&
          entry.reviewState === "pending" &&
          !drafts[key]
        )
          void answer(editor.value, {
            accept: true,
            label: editor.valid ? entry.answer : "留空",
          });
        return;
      }
      if (!enter) return;
      if (item.kind === "confirm") enterConfirm();
      else actions.skip(item);
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });
  const header = (
    <Card.Header className="console-card-header">
      <div className="console-card-title">
        <Card.Title>{item.title}</Card.Title>
        <Card.Description>
          {item.company || pageHost(row?.url)}
          {item.profileName ? ` · Profile：${item.profileName}` : ""}
          {row?.operator && row.operator !== "person" ? " · AI 正在操作" : ""}
        </Card.Description>
      </div>
      <div className="console-card-tools">
        <Chip
          size="sm"
          variant="soft"
          color={item.kind === "confirm" ? "accent" : "warning"}
        >
          {itemLabel(item)}
        </Chip>
        <Button size="sm" variant="secondary" onPress={locate}>
          在网页中查看 <Kbd className="console-kbd">G</Kbd>
        </Button>
      </div>
    </Card.Header>
  );
  const banner = (
    <>
      {change && (
        <div className="console-change" role="alert">
          <p>{change.text}</p>
          <Button size="sm" variant="secondary" onPress={actions.acknowledge}>
            {change.gone
              ? "知道了，下一项"
              : change.toPage
                ? "去答新出现的题"
                : "知道了"}{" "}
            <Kbd className="console-kbd">↵</Kbd>
          </Button>
        </div>
      )}
      {loading && (
        <p className="console-status" role="status">
          {loading}
        </p>
      )}
    </>
  );
  const later = (
    <Button size="sm" variant="ghost" onPress={() => actions.defer(item)}>
      稍后处理
    </Button>
  );
  let body = null,
    footer = null;
  if (item.kind === "answer" && entry) {
    const draft = drafts[key];
    // A draft remembers its field and question, so a reloaded page's
    // recovered review can take it back.
    const keepDraft = (value) =>
      setDrafts((current) => ({
        ...current,
        [key]: {
          ...value,
          fieldId: String(entry.fieldId || ""),
          question: entry.question,
        },
      }));
    const editorProps = {
      entry,
      state,
      inputRef,
      onAnswer: (value, version, label) =>
        void answer(value, {
          ...(version === undefined ? {} : { version }),
          label,
        }),
    };
    const canAccept =
      (entry.editor?.valid || entry.canKeepBlank) &&
      entry.reviewState === "pending" &&
      !draft &&
      !entry.editor.disabled &&
      !state.pending;
    body = (
      <>
        <div className="console-question-block">
          <p className="console-question-text">{entry.question}</p>
          {entry.originalQuestion &&
            entry.originalQuestion !== entry.question && (
              <p className="console-question-original">
                {entry.originalQuestion}
              </p>
            )}
        </div>
        <div className="console-answer-line">
          <span className="console-answer">{entry.answer}</span>
          {state.pending ? (
            <Spinner
              size="sm"
              aria-label={state.loadingOptions ? "正在加载选项" : "正在填入"}
            />
          ) : (
            <SourceChip source={entry.source} />
          )}
        </div>
        {entry.reason && <p className="console-reason">{entry.reason}</p>}
        {entry.editor &&
          (entry.editor.kind === "options" ? (
            <OptionsEditor
              entry={entry}
              state={state}
              onOptions={(query) => void loadOptions(query)}
              inputRef={inputRef}
            />
          ) : ["buttons", "select"].includes(entry.editor.kind) ? (
            <ChoiceEditor key={entry.editor.version} {...editorProps} />
          ) : entry.editor.kind === "multiple" ? (
            <MultipleEditor
              {...editorProps}
              blocked={blocked}
              draft={draft}
              onDraft={keepDraft}
            />
          ) : (
            <TextEditor {...editorProps} draft={draft} onDraft={keepDraft} />
          ))}
        {(state.error || entry.error) && (
          <p className="console-error" role="alert">
            {state.error || entry.error}
          </p>
        )}
        <div className="console-row-actions">
          {canAccept && (
            <Button
              size="sm"
              variant="secondary"
              onPress={() =>
                void answer(entry.editor.value, {
                  accept: true,
                  label: entry.editor.valid ? entry.answer : "留空",
                })
              }
            >
              {/* An optional question the page shows blank can stay blank. */}
              {entry.editor.valid ? "保留网页当前答案" : "保持留空"}{" "}
              <Kbd className="console-kbd">↵</Kbd>
            </Button>
          )}
          {later}
        </div>
        <Checkbox
          className="console-scope"
          isSelected={!!chosenGlobal}
          onChange={(value) =>
            setGlobal((current) => ({ ...current, [item.key]: value }))
          }
        >
          <Checkbox.Content>
            <Checkbox.Control>
              <Checkbox.Indicator />
            </Checkbox.Control>
            以后所有公司都这样答
          </Checkbox.Content>
        </Checkbox>
      </>
    );
  } else if (item.kind === "answer") {
    body = <p className="console-hint">这道题暂时读不到内容。</p>;
  } else if (item.kind === "web") {
    body = (
      <>
        <p className="console-question-text">{item.text}</p>
        <p className="console-hint">
          {item.reason
            ? `${completionIssueLabels[item.reason]}，请到网页中处理。`
            : "这一题不能在答题台作答，请到网页中处理。"}
        </p>
        <div className="console-row-actions">
          <Button size="sm" variant="secondary" onPress={locate}>
            去网页处理 <Kbd className="console-kbd">G</Kbd>
          </Button>
          <Button size="sm" variant="ghost" onPress={() => actions.skip(item)}>
            下一项 <Kbd className="console-kbd">↵</Kbd>
          </Button>
          {later}
        </div>
      </>
    );
  } else if (item.kind === "status") {
    const group = row ? pageGroup(row) : "idle";
    body = (
      <>
        <p className="console-question-text">
          {row?.status?.text || item.text || "请到网页查看"}
        </p>
        <div className="console-row-actions">
          {row &&
            !hasReview(row) &&
            row.status?.canFill &&
            !["working", "submitted"].includes(group) && (
              <Button
                size="sm"
                variant="secondary"
                isPending={pending === "prepare"}
                isDisabled={blocked}
                onPress={() => void prepare()}
              >
                准备本页回答
              </Button>
            )}
          <Button size="sm" variant="secondary" onPress={locate}>
            去网页 <Kbd className="console-kbd">G</Kbd>
          </Button>
          <Button size="sm" variant="ghost" onPress={() => actions.skip(item)}>
            下一项 <Kbd className="console-kbd">↵</Kbd>
          </Button>
          {later}
        </div>
      </>
    );
  } else if (item.kind === "confirm") {
    const settled = reviewItems(row).filter(
      (value) => value.reviewState !== "pending",
    );
    const summaries = reviewItems(row).filter((value) =>
      item.drafts.includes(value.id),
    );
    const keyAnswers = data?.keyAnswers || [];
    const unsent = reviewItems(row).filter(
      (value) =>
        value.editor && drafts[`${row?.tabId}:${row?.review?.id}:${value.id}`],
    );
    body = (
      <>
        <p className="console-status" role="status">
          {data?.status ||
            (open.length
              ? `这一页还有 ${open.length} 项未完成`
              : item.submit
                ? "这一页已答完，确认后提交申请"
                : "这一页已答完，确认后网页继续")}
        </p>
        {keyAnswers.length > 0 && (
          <section aria-label="关键答案" className="console-key-answers">
            <h3 className="console-group-title">关键答案</h3>
            <ul>
              {keyAnswers.map((answer) => (
                <li key={answer.fieldId || answer.question}>
                  <span className="console-key-question">
                    {answer.question}
                  </span>
                  <span className="console-answer-line">
                    <span className="console-answer">{answer.answer}</span>
                    <SourceChip source={answer.source} />
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {summaries.length > 0 && (
          <section aria-label="提交前核对的草稿">
            <h3 className="console-group-title">
              提交前核对的草稿 · {summaries.length} 项
            </h3>
            <ol className="console-questions">
              {summaries.map((draft) => (
                <li key={draft.id} className="console-question">
                  <span className="console-question-text">
                    {draft.question}
                  </span>
                  <span className="console-answer">{draft.answer}</span>
                  {draft.reason && (
                    <p className="console-reason">{draft.reason}</p>
                  )}
                </li>
              ))}
            </ol>
            <div className="console-row-actions">
              <Button
                size="sm"
                variant="secondary"
                isDisabled={!unread}
                onPress={() => markRead(readKey)}
              >
                {unread ? "我已读完草稿" : "已读完草稿"}
              </Button>
            </div>
          </section>
        )}
        {unsent.length > 0 && (
          <section aria-label="尚未填入的输入">
            <h3 className="console-group-title">
              尚未填入的输入 · {unsent.length} 项
            </h3>
            <ol className="console-questions">
              {unsent.map((value) => {
                const draft =
                  drafts[`${row.tabId}:${row.review.id}:${value.id}`];
                return (
                  <li key={value.id} className="console-question">
                    <span className="console-question-text">
                      {value.question}
                    </span>
                    <span className="console-answer">
                      {draft.text ?? (draft.values || []).join("、")}
                    </span>
                  </li>
                );
              })}
            </ol>
            <p className="console-hint">
              确认时不会填入这些输入；要用它们，请回到那道题按 Enter 填入。
            </p>
          </section>
        )}
        {settled.length > 0 && (
          <details className="console-settled">
            <summary>已填 · {settled.length} 项</summary>
            <ol className="console-questions">
              {settled.map((value) => (
                <li key={value.id} className="console-question">
                  <span className="console-question-text">
                    {value.question}
                  </span>
                  <span className="console-answer-line">
                    <span className="console-answer">{value.answer}</span>
                    <SourceChip source={value.source} />
                  </span>
                </li>
              ))}
            </ol>
          </details>
        )}
        <div className="console-row-actions">{later}</div>
      </>
    );
    // Submitting is its own action: a pointer click on a button that names
    // what is submitted. Enter and key presses on the button never submit.
    const press = (event) => {
      const keyboard = event?.pointerType === "keyboard";
      if (item.submit && keyboard) {
        notify("提交只能用鼠标点击「确认并提交」。");
        return;
      }
      void confirm({ keyboard });
    };
    // A submit leaves nothing for later: every open item is settled first.
    // Elsewhere, confirming accepts the page's current answers, open ones
    // included, and a page with blanks or errors stops for the person.
    const submitBlocked = item.submit && open.length > 0;
    // What is left and where it is settled: questions here, or the page.
    const openWeb = open.length - openAnswers.length;
    const blockedHint = [
      openAnswers.length
        ? `还有 ${openAnswers.length} 项未处理，处理完才能提交；稍后处理的题也要先作答、保留网页当前答案或保持留空。`
        : "",
      openWeb
        ? `还有 ${openWeb} 项要在网页处理：点「在网页中查看」改好后，这里会更新，才能提交。`
        : "",
    ].join("");
    footer = (
      <Card.Footer className="console-card-footer">
        {item.submit && (
          <dl className="console-submit-facts" aria-label="将要提交">
            <div>
              <dt>公司</dt>
              <dd>{item.company || pageHost(row?.url) || "未知"}</dd>
            </div>
            <div>
              <dt>岗位</dt>
              <dd>{item.title}</dd>
            </div>
            <div>
              <dt>Profile</dt>
              <dd>{item.profileName || "未知"}</dd>
            </div>
          </dl>
        )}
        <Button
          fullWidth
          variant={open.length ? "secondary" : "primary"}
          isDisabled={!canConfirm || submitBlocked || unread}
          isPending={pending === "confirm"}
          onPress={press}
        >
          {item.submit
            ? confirmLabels.submit
            : open.length
              ? `确认网页当前答案（还有 ${open.length} 项未核对）`
              : confirmLabels[item.action] || "确认这些答案"}
        </Button>
        <p className="console-hint">
          {submitBlocked
            ? blockedHint
            : unread
              ? item.submit
                ? "读完草稿并点「我已读完草稿」后才能提交。"
                : "读完草稿并点「我已读完草稿」后，按 Enter 或点按钮确认。"
              : item.submit
                ? "提交只能用鼠标点击，按键不会提交。"
                : open.length
                  ? "未核对的题会按网页当前答案确认；仍有空着的必填项或网页提示时，网页会停下，交给你在网页处理。"
                  : "按 Enter 确认，网页随后按你的设置继续。"}
        </p>
      </Card.Footer>
    );
  }
  return (
    <Card
      ref={cardRef}
      className="console-card"
      tabIndex={-1}
      data-kind={item.kind}
    >
      {header}
      <Card.Content className="console-card-body">
        {banner}
        {body}
      </Card.Content>
      {footer}
    </Card>
  );
}

// An item already done (or no longer waiting) seen again with ←: read only.
function PastCard({ entry, row, onReturn }) {
  const progress = row ? pageProgress(row) : null;
  const state =
    entry.kind === "confirm"
      ? progress?.kind === "submitted"
        ? "已提交"
        : "已确认"
      : entry.done
        ? progress?.kind === "submitted"
          ? "已提交"
          : "已作答"
        : "已不在待办中";
  return (
    <Card className="console-card" data-kind="past">
      <Card.Header className="console-card-header">
        <div className="console-card-title">
          <Card.Title>{entry.title}</Card.Title>
          <Card.Description>
            {entry.company}
            {entry.profileName ? ` · Profile：${entry.profileName}` : ""}
          </Card.Description>
        </div>
        <div className="console-card-tools">
          <Chip size="sm" variant="soft" color="success">
            {state}
          </Chip>
        </div>
      </Card.Header>
      <Card.Content className="console-card-body">
        <p className="console-hint">只能查看，不能修改。</p>
        {entry.question && (
          <p className="console-question-text">{entry.question}</p>
        )}
        {entry.answer && (
          <div className="console-answer-line">
            <span className="console-answer">{entry.answer}</span>
            <SourceChip source={entry.source} />
          </div>
        )}
        {entry.keyAnswers?.length > 0 && (
          <section aria-label="关键答案" className="console-key-answers">
            <h3 className="console-group-title">关键答案</h3>
            <ul>
              {entry.keyAnswers.map((answer) => (
                <li key={answer.fieldId || answer.question}>
                  <span className="console-key-question">
                    {answer.question}
                  </span>
                  <span className="console-answer">{answer.answer}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className="console-row-actions">
          <Button size="sm" variant="secondary" onPress={onReturn}>
            回到当前 <Kbd className="console-kbd">↵</Kbd>
          </Button>
        </div>
      </Card.Content>
    </Card>
  );
}

// Progress only: the list never selects a page.
function PageList({ rows, order, current }) {
  const byTab = new Map(rows.map((row) => [row.tabId, row]));
  const pages = [
    ...order.filter((id) => byTab.has(id)),
    ...rows.map((row) => row.tabId).filter((id) => !order.includes(id)),
  ]
    .map((id) => byTab.get(id))
    .map((row) => ({ row, progress: pageProgress(row) }))
    .filter((page) => page.progress);
  if (!pages.length) return null;
  return (
    <nav className="console-list" aria-label="投递进度">
      <ul className="console-progress">
        {pages.map(({ row, progress }) => (
          <li
            key={row.tabId}
            className="console-progress-item"
            aria-current={row.tabId === current ? "true" : undefined}
          >
            <span className="console-list-title">{pageTitle(row)}</span>
            <span className="console-list-meta">
              {row.company || pageHost(row.url)}
            </span>
            <Chip
              size="sm"
              variant="soft"
              color={progressColors[progress.kind]}
            >
              {progress.text}
            </Chip>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function describe(item, row, extra = {}) {
  const entry = reviewItems(row).find((value) => value.id === item.itemId);
  return {
    key: item.key,
    kind: item.kind,
    tabId: item.tabId,
    title: item.title,
    company: item.company,
    profileName: item.profileName,
    question: entry?.question || item.text || row?.status?.text || "",
    answer: entry?.answer || "",
    source: entry?.source || "",
    keyAnswers: item.kind === "confirm" ? row?.review?.data?.keyAnswers : [],
    done: false,
    ...extra,
  };
}

export function ConsoleApp() {
  const [state, setState] = useState({
    rows: [],
    loaded: false,
    error: "",
    removed: [],
  });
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
  const memoryRef = useRef(createQueueMemory());
  const [tick, setTick] = useState(0);
  const memory = useMemo(() => {
    memoryRef.current = observeRows(
      forgetTabs(memoryRef.current, removed),
      rows,
    );
    return memoryRef.current;
  }, [rows, removed, tick]);
  const queue = useMemo(() => buildQueue(rows, memory), [rows, memory]);
  const [current, setCurrent] = useState(null);
  const [change, setChange] = useState(null);
  const [trail, setTrail] = useState([]);
  const [back, setBack] = useState(null);
  const [notice, setNotice] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [readDrafts, setReadDrafts] = useState({});
  const [global, setGlobal] = useState({});
  const armedAt = useRef(0);
  const busy = useRef(0);
  const focusIntent = useRef(false);
  const prepared = useRef(new Set());
  // Status occurrences already prepared outlive this console window, so
  // reopening it never prepares the same page again.
  const [preparedRead, setPreparedRead] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => chrome.storage?.session?.get?.(PREPARED))
      .then((stored) => {
        for (const key of stored?.[PREPARED] || []) prepared.current.add(key);
      })
      .catch(() => {})
      .finally(() => live && setPreparedRead(true));
    return () => {
      live = false;
    };
  }, []);
  const seenQueue = useRef([]);
  // The item the console last moved to, as it was then: shown with its change
  // notice when it is gone before it was ever shown.
  const target = useRef(null);
  // Confirmations the person just made; never shown again by themselves while
  // their page still reports them.
  const confirmedKeys = useRef(new Set());
  const lastItem = useRef(null);
  const lastRow = useRef(null);
  const armed = useCallback(() => isArmed(armedAt.current, Date.now()), []);
  const rowOf = (tabId) => rows.find((row) => row.tabId === tabId) || null;
  const live = current
    ? queue.find((item) => item.key === current.key) || null
    : null;
  const row = current ? rowOf(current.tabId) : null;
  const closed = !!current && removed.includes(current.tabId);
  // A page that reloads or is still working keeps the item it showed.
  const loading =
    !current || live || closed
      ? ""
      : !row
        ? "页面正在加载…"
        : !row.review?.data &&
            (row.reviewPending || pageGroup(row) === "working")
          ? "网页正在处理…"
          : "";
  if (live && row) {
    seenQueue.current = queue;
    lastItem.current = live;
    lastRow.current = row;
  }
  // Handlers run after awaits; they read the latest render, never a stale one.
  const latest = useRef(null);
  latest.current = { rows, queue, current, change, trail, back };
  const noticeTimer = useRef(null);
  const noticeRef = useRef(null);
  const notify = (text, error = false) => {
    noticeRef.current = { text, error };
    setNotice({ text, error });
    clearTimeout(noticeTimer.current);
    // Confirmations fade; errors stay until the next notice.
    if (!error)
      noticeTimer.current = setTimeout(() => {
        noticeRef.current = null;
        setNotice(null);
      }, 6000);
  };
  // Information never replaces an error the person has not seen through.
  const inform = (text) => {
    if (!noticeRef.current?.error) notify(text);
  };
  function goTo(item, { focus = true } = {}) {
    setChange(null);
    setBack(null);
    if (!item) {
      setCurrent(null);
      return;
    }
    const page =
      latest.current.rows.find((value) => value.tabId === item.tabId) || null;
    target.current = item;
    setCurrent(snapshotItem(item, page));
    armedAt.current = Date.now();
    focusIntent.current = focus;
  }
  function remember(item, extra) {
    const page =
      latest.current.rows.find((value) => value.tabId === item.tabId) ||
      lastRow.current;
    const entry = describe(item, page, extra);
    setTrail((list) =>
      [...list.filter((value) => value.key !== item.key), entry].slice(-50),
    );
  }
  const actions = {
    answered(item, answer) {
      remember(item, { done: true, answer, source: "你的回答" });
      const { queue } = latest.current;
      goTo(nextItem(queue, queue, item.key));
    },
    confirmed(item) {
      remember(item, { done: true });
      confirmedKeys.current.add(item.key);
      notify(`已确认「${item.title}」，网页继续处理。`);
      const { queue } = latest.current;
      goTo(
        nextItem(
          queue.filter((value) => value.tabId !== item.tabId),
          queue,
          item.key,
          { leavePage: true },
        ),
      );
    },
    added(count) {
      setChange({
        gone: false,
        toPage: true,
        text: `网页新出现 ${count} 道题`,
      });
      armedAt.current = Date.now();
    },
    skip(item) {
      remember(item, {});
      const { queue } = latest.current;
      goTo(nextItem(queue, queue, item.key));
    },
    defer(item) {
      const before = latest.current.queue;
      memoryRef.current = deferItem(memoryRef.current, item);
      setTick((value) => value + 1);
      const after = buildQueue(latest.current.rows, memoryRef.current);
      remember(item, {});
      goTo(
        nextItem(after, before, item.key, {
          leavePage: item.kind !== "answer",
        }),
      );
    },
    toPage(tabId) {
      const first = latest.current.queue.find(
        (value) => value.tabId === tabId && value.kind === "answer",
      );
      if (first) goTo(first);
    },
    acknowledge() {
      const { change, current, queue, rows } = latest.current;
      if (!change || !current) return;
      if (change.gone) {
        if (lastItem.current?.key === current.key)
          remember(lastItem.current, {});
        goTo(nextItem(queue, seenQueue.current, current.key));
        return;
      }
      if (change.toPage) {
        const first = queue.find(
          (value) => value.tabId === current.tabId && value.kind !== "confirm",
        );
        if (first) {
          goTo(first);
          return;
        }
      }
      const item = queue.find((value) => value.key === current.key);
      if (item)
        setCurrent(
          snapshotItem(
            item,
            rows.find((value) => value.tabId === item.tabId),
          ),
        );
      setChange(null);
      armedAt.current = Date.now();
    },
    // The person has seen the item as it is now (after an error reply).
    resnapshot() {
      const { current, queue, rows } = latest.current;
      const item = current && queue.find((value) => value.key === current.key);
      if (item)
        setCurrent(
          snapshotItem(
            item,
            rows.find((value) => value.tabId === item.tabId),
          ),
        );
    },
  };
  function goBack() {
    const { trail, back, queue } = latest.current;
    const index = back === null ? trail.length - 1 : back - 1;
    if (index < 0) return;
    const entry = trail[index];
    const item = queue.find((value) => value.key === entry.key);
    if (item) {
      setTrail(trail.slice(0, index));
      goTo(item);
      return;
    }
    setBack(index);
    armedAt.current = Date.now();
  }
  // Something to do appeared while nothing was shown: show it, without focus.
  useEffect(() => {
    for (const key of confirmedKeys.current)
      if (!queue.some((item) => item.key === key))
        confirmedKeys.current.delete(key);
    const first = queue.find((item) => !confirmedKeys.current.has(item.key));
    if (!current && back === null && first) goTo(first, { focus: false });
  }, [current, back, queue]);
  // A closed tab hands over to the next item.
  useEffect(() => {
    if (!closed) return;
    notify("这一页已关闭，已转到下一项。");
    goTo(
      nextItem(
        queue.filter((value) => value.tabId !== current.tabId),
        seenQueue.current,
        current.key,
        { leavePage: true },
      ),
      { focus: false },
    );
  }, [closed]);
  // The current item changing under the person is said, never skipped.
  useEffect(() => {
    if (!current || change || busy.current || loading || closed) return;
    const found = itemChange(current, live, row);
    if (found) {
      setChange(found);
      armedAt.current = Date.now();
    }
  }, [queue, rows, current, change, loading, closed]);
  // Automatic preparation: once per status occurrence, only for a started page
  // the person operates that stopped because required answers are missing.
  useEffect(() => {
    if (!state.loaded || !preparedRead) return;
    for (const page of rows) {
      if (!shouldPrepare(page, memoryRef.current.profiles[page.tabId]))
        continue;
      const key = preparationKey(page);
      if (prepared.current.has(key)) continue;
      prepared.current.add(key);
      if (prepared.current.size > 500)
        prepared.current.delete(prepared.current.values().next().value);
      Promise.resolve()
        .then(() =>
          chrome.storage?.session?.set?.({ [PREPARED]: [...prepared.current] }),
        )
        .catch(() => {});
      const title = pageTitle(page);
      void controller.prepare(page).then((result) => {
        if (result?.error)
          notify(`「${title}」未能自动准备回答：${result.error}`, true);
        // Only a page that now waits with answers to check is announced.
        else if (result?.ok && result.pendingReview)
          inform(`已为「${title}」准备回答。`);
      });
    }
  }, [rows, state.loaded, preparedRead]);
  useEffect(() => {
    if (!state.loaded) return;
    // Typed drafts outlive a reload: a reloaded page recovers its review
    // under a new id, and a typed text follows the same field and question
    // there. A closed page or a replaced set of questions drops them.
    setDrafts((current) => {
      let changed = false;
      const next = {};
      for (const [key, draft] of Object.entries(current)) {
        const tabId = Number(key.split(":")[0]);
        const row = rows.find((value) => value.tabId === tabId);
        if (removed.includes(tabId)) {
          changed = true;
          continue;
        }
        if (!row?.review || key.startsWith(`${tabId}:${row.review.id}:`)) {
          next[key] = draft;
          continue;
        }
        changed = true;
        const same =
          typeof draft.text === "string" && draft.fieldId
            ? reviewItems(row).find(
                (value) =>
                  String(value.fieldId || "") === draft.fieldId &&
                  value.question === draft.question &&
                  value.reviewState === "pending" &&
                  ["text", "textarea"].includes(value.editor?.kind),
              )
            : null;
        if (same)
          next[`${tabId}:${row.review.id}:${same.id}`] = {
            ...draft,
            version: same.editor.version,
          };
      }
      return changed ? next : current;
    });
  }, [rows, state.loaded]);
  const summary = consoleSummary(rows);
  useEffect(() => {
    document.title = summary.questions
      ? `(${summary.questions}) 答题台 · jobs`
      : "答题台 · jobs";
  }, [summary.questions]);
  // ← goes back (read-only once done); Enter returns from a past item.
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
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        goBack();
      } else if (
        event.key === "Enter" &&
        latest.current.back !== null &&
        !(event.target instanceof Element && event.target.closest("button,a"))
      ) {
        event.preventDefault();
        if (armed()) {
          setBack(null);
          armedAt.current = Date.now();
        }
      }
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });
  const answers = queue.filter((item) => item.kind === "answer").length;
  const shownItem =
    live ||
    (current && lastItem.current?.key === current.key
      ? lastItem.current
      : current && target.current?.key === current.key
        ? target.current
        : null);
  // While loading or after a change, the item stays as the person last saw it.
  const shownRow = live
    ? row
    : lastRow.current?.tabId === current?.tabId
      ? lastRow.current
      : row;
  return (
    <ArmContext.Provider value={armed}>
      <main className="console">
        <header className="console-header">
          <div className="console-brand">
            <strong>jobs</strong>
            <span>答题台</span>
          </div>
          <div className="console-summary" aria-live="polite">
            <Chip
              color={
                summary.error ? "danger" : queue.length ? "warning" : "default"
              }
              variant="soft"
            >
              {queue.length ? `还有 ${queue.length} 件事` : "没有要你处理的事"}
              {answers ? ` · 待答 ${answers} 题` : ""}
            </Chip>
          </div>
        </header>
        {notice && (
          <p
            className="console-notice"
            role={notice.error ? "alert" : "status"}
            data-error={notice.error || undefined}
          >
            {notice.text}
          </p>
        )}
        {state.error && (
          <p className="console-notice" role="alert" data-error="true">
            {state.error}
          </p>
        )}
        {!state.loaded ? (
          <div className="console-empty">
            <Spinner aria-label="正在读取" />
          </div>
        ) : !rows.length && !current ? (
          <div className="console-empty">
            <p>还没有打开的投递页面。</p>
            <p className="console-hint">
              打开岗位申请页后，这里一次显示一件要你处理的事：答题、去网页处理或确认本页。
            </p>
          </div>
        ) : (
          <div className="console-layout">
            <PageList
              rows={rows}
              order={memory.order}
              current={current?.tabId}
            />
            <section className="console-main" aria-label="当前事项">
              {back !== null && trail[back] ? (
                <PastCard
                  entry={trail[back]}
                  row={rowOf(trail[back].tabId)}
                  onReturn={() => {
                    setBack(null);
                    armedAt.current = Date.now();
                  }}
                />
              ) : current && shownItem ? (
                <ItemCard
                  key={current.key}
                  item={shownItem}
                  row={shownRow}
                  loading={loading}
                  change={change}
                  controller={controller}
                  notify={notify}
                  drafts={drafts}
                  setDrafts={setDrafts}
                  global={global}
                  setGlobal={setGlobal}
                  readDrafts={readDrafts}
                  markRead={(key) => {
                    setReadDrafts((value) => ({ ...value, [key]: true }));
                    armedAt.current = Date.now();
                  }}
                  busy={busy}
                  focusIntent={focusIntent}
                  actions={actions}
                />
              ) : current ? (
                <div className="console-empty">
                  <p className="console-status" role="status">
                    页面正在加载…
                  </p>
                </div>
              ) : (
                <div className="console-empty">
                  <p>暂时没有要你处理的事。</p>
                  <p className="console-hint">
                    新的题目或要确认的页面出现后会显示在这里。
                  </p>
                </div>
              )}
              <details className="console-keys">
                <summary>快捷键</summary>
                <p>
                  <Kbd>1</Kbd>–<Kbd>9</Kbd> 选择 · <Kbd>↵</Kbd>{" "}
                  保留当前答案、下一项或确认本页 · <Kbd>←</Kbd>{" "}
                  上一项（已完成的只能查看） · <Kbd>G</Kbd> 在网页中查看 ·{" "}
                  <Kbd>⌥⇧J</Kbd> 从任意页面回到答题台
                </p>
                <p>
                  提交只能用鼠标点击「确认并提交」。新出现的题目约半秒内不响应数字和
                  Enter。
                </p>
              </details>
            </section>
          </div>
        )}
      </main>
    </ArmContext.Provider>
  );
}

if (typeof document !== "undefined" && document.getElementById("root"))
  createRoot(document.getElementById("root")).render(<ConsoleApp />);
