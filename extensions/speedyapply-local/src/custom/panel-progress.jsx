import { pendingReviewItem } from "./completion-issues.js";
import React, { useEffect, useRef, useState } from "react";
import {
  Button,
  Card,
  Chip,
  Input,
  Label,
  Spinner,
  TextField,
} from "@heroui/react";
import { createPanelController } from "./panel-controller.js";
import { createReviewView } from "./review-view.js";
import {
  completionIssueLabel,
  issueQuestion,
  outsideIssues,
  readCompletionIssues,
} from "./completion-issues.js";
import { jobLabel, queueGroup, queueLabels } from "./console-model.js";
import { DeferButton, focusPage } from "./panel-pages.jsx";
import {
  statusGroup,
  statusLabels,
  statusColors,
  canRecheckSection,
  sectionNames,
  sectionStates,
} from "./status-catalog.js";
import { validEmailVerificationCode } from "./email-verification.js";

// What the plugin does once the page is filled, from the person's settings.
function nextStep(settings) {
  if (!settings) return "";
  if (!settings.autoClickNextPage) return "填好本页后停下，等你点下一步";
  return settings.autoSubmit
    ? "填好后自动翻页，最后一页自动提交"
    : "填好后自动翻页，最后一页停下等你提交";
}

const runLabels = { start: "开始", pause: "暂停", resume: "继续" };

function VerificationInput({ length, numeric, fill }) {
  const [code, setCode] = useState("");
  const [feedback, setFeedback] = useState(null);
  const [busy, setBusy] = useState(false);
  const trimmed = code.trim();
  const valid = validEmailVerificationCode(trimmed, length, numeric);
  async function apply(event) {
    event.preventDefault();
    if (busy || !valid) return;
    setBusy(true);
    setFeedback(null);
    setCode("");
    try {
      await fill(trimmed);
      setFeedback({ text: "验证码已填入，请在原网页提交。" });
    } catch (error) {
      setFeedback({ error: true, text: error.message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="panel-verification" onSubmit={apply}>
      <TextField
        value={code}
        onChange={(value) => {
          setCode(value);
          setFeedback(null);
        }}
        isDisabled={busy}
      >
        <Label>邮箱验证码</Label>
        <Input
          variant="secondary"
          type="password"
          autoComplete="off"
          inputMode={numeric ? "numeric" : undefined}
          placeholder={`${length} 位${numeric ? "数字" : "字母或数字"}`}
        />
      </TextField>
      <Button type="submit" size="sm" isDisabled={busy || !valid}>
        {busy ? "正在填入…" : "填入网页"}
      </Button>
      {feedback && (
        <p
          role={feedback.error ? "alert" : "status"}
          className="popup-hint"
          data-error={!!feedback.error}
        >
          {feedback.text}
        </p>
      )}
    </form>
  );
}

/**
 * @typedef {object} PanelState
 * @property {string} text
 * @property {string} [observedPhase]
 * @property {{data?: {items: any[], blockers?: any[]}}} [review]
 * @property {{canFill?: boolean, canRetrySignIn?: boolean, signInMethods?: string[], dismissible?: boolean,
 *   canRestore?: boolean, verification?: {id: string, length: number, numeric?: boolean},
 *   phase?: string, blockers?: any[], run?: string,
 *   sections?: {name:string,state:string,done?:number,total?:number}[]}} [status]
 * @property {{mode:string}} [operator]
 * @property {{title?:string, company?:string}} [job]
 * @property {string} [title]
 * @property {string} [url]
 * @property {number} [tabId]
 * @property {(action:string,fieldId?:string)=>Promise<unknown>} [statusAction]
 * @property {(...args:any[])=>Promise<unknown>} [fillVerification]
 * @property {(mode:string)=>Promise<unknown>} [setOperator]
 */

// One task card: what is happening, what is left, and the next action.
// A live review owns its questions and the page's remaining items.
export function PanelProgress({
  onState = undefined,
  pages = [],
  settings = undefined,
  children = undefined,
}) {
  const [state, setState] = useState(
    /** @type {PanelState} */
    ({ text: "正在读取投递状态…" }),
  );
  const [error, setError] = useState("");
  const container = useRef(null);
  const review = state.review?.data;
  const current = pages.find((row) => row.tabId === state.tabId);
  const verification = state.status?.verification;
  const sections = state.status?.sections;
  const group = review
    ? "attention"
    : statusGroup(state.observedPhase || state.status?.phase || "");
  const left = review
    ? // Older page scripts omit reviewState; the card shows those as pending.
      review.items.filter(pendingReviewItem).length +
      outsideIssues(review.blockers, review.items).length
    : 0;
  const blockers = review ? [] : readCompletionIssues(state.status?.blockers);
  const agent = state.operator && state.operator.mode !== "person";
  const recheck =
    !agent &&
    state.status?.run === "started" &&
    canRecheckSection(state.status.phase, sections);
  // One button follows the application: 开始 before it starts, 暂停 while it
  // runs, 继续 once paused. A submitted application has nothing to control.
  const runAction =
    group === "submitted"
      ? ""
      : { ready: "start", started: "pause", queued: "pause", paused: "resume" }[
          state.status?.run
        ] || "";
  const job = jobLabel({
    jobTitle: state.job?.title,
    company: state.job?.company,
    title: state.title,
    url: state.url,
  });
  const choosing = !agent && !!state.status?.signInMethods?.length;
  const deferButton = !agent && current && group !== "submitted" && (
    <DeferButton
      key={current.tabId}
      row={current}
      onDeferred={(next) => {
        if (next) void focusPage(next);
      }}
    />
  );
  const deferred = current && queueGroup(current) === "deferred";
  useEffect(() => {
    const view = createReviewView();
    view.attach(container.current, container.current, () => {});
    const controller = createPanelController(
      chrome,
      (next) => {
        setState(next);
        setError("");
        view.show(next.review?.data || null, next.act);
      },
      focusPage,
    );
    void controller.start();
    return () => {
      controller.dispose();
      view.show(null);
    };
  }, []);
  useEffect(() => onState?.(state), [state]);
  async function act(action, fieldId = undefined) {
    try {
      await state.statusAction?.(action, fieldId);
    } catch (error) {
      setError(error.message);
    }
  }
  return (
    <Card className="panel-task" aria-label="本页进度">
      <Card.Header className="panel-task-header">
        {(state.title || state.url) && (
          <div className="panel-task-title">
            <Card.Title title={state.title}>{job.title}</Card.Title>
            {job.company && <span className="popup-hint">{job.company}</span>}
          </div>
        )}
        <div className="panel-status-line">
          {state.status || review || agent ? (
            <Chip
              size="sm"
              variant="soft"
              color={agent ? "accent" : statusColors[group]}
            >
              {agent
                ? queueLabels.agent
                : deferred
                  ? queueLabels.deferred
                  : statusLabels[group]}
            </Chip>
          ) : null}
          <p id="jobs-panel-status" role="status" className="popup-detail">
            {review &&
            !verification &&
            !state.status?.phase?.startsWith("mail-")
              ? left
                ? `还差 ${left} 项`
                : "已答完，确认后继续"
              : state.text}
          </p>
          {group === "working" && <Spinner size="sm" aria-hidden="true" />}
        </div>
        {!choosing && deferButton}
        {sections?.length > 0 && group !== "submitted" && !verification && (
          <details className="panel-steps" key={state.tabId}>
            <summary>本页步骤</summary>
            <ol>
              {sections.map(({ name, state, done, total }) => (
                <li key={name} data-state={state}>
                  <span>{sectionNames[name]}</span>
                  <span>
                    {total ? `${done}/${total} · ` : ""}
                    {sectionStates[state]}
                  </span>
                </li>
              ))}
            </ol>
          </details>
        )}
        {group === "working" &&
          !state.status?.phase?.startsWith("mail-") &&
          nextStep(settings) && (
            <p className="popup-hint panel-next">{nextStep(settings)}</p>
          )}
      </Card.Header>
      <Card.Content className="panel-task-body">
        {choosing && (
          <>
            <div className="panel-sign-in" role="group" aria-label="登录方式">
              {state.status.signInMethods.map((method) => (
                <Button
                  key={method}
                  size="sm"
                  variant="secondary"
                  onPress={() => void act("sign-in:" + method)}
                >
                  {
                    {
                      email: "Email",
                      google: "Google",
                      apple: "Apple",
                      linkedin: "LinkedIn",
                    }[method]
                  }
                </Button>
              ))}
            </div>
            {state.status.signInMethods.includes("email") && (
              <p className="popup-hint">选 Email 后，下次自动进入邮箱登录。</p>
            )}
          </>
        )}
        {verification && state.status?.phase !== "mail-pressed" && (
          <VerificationInput
            key={`${state.tabId}:${verification.id}`}
            length={verification.length}
            numeric={verification.numeric}
            fill={state.fillVerification}
          />
        )}
        {agent && (
          <div className="panel-operator">
            <span className="popup-hint">AI 写的答案不会记为你的回答</span>
            <Button
              size="sm"
              variant="ghost"
              onPress={() =>
                void state
                  .setOperator("person")
                  .catch((error) => setError(error.message))
              }
            >
              交还给我
            </Button>
          </div>
        )}
        {blockers.length > 0 && (
          <div className="panel-blockers" aria-live="polite">
            <p className="panel-group-title">
              到网页处理 · {blockers.length} 项
            </p>
            <ul aria-label="待完成项">
              {blockers.map((item) => (
                <li key={item.fieldId}>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="web-question"
                    onPress={() => void act("locate", item.fieldId)}
                  >
                    {issueQuestion(item)}
                  </Button>
                  <span className="popup-hint">
                    {completionIssueLabel(item)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div ref={container} id="jobs-panel-review" />
        {((choosing && deferButton) ||
          runAction ||
          state.status?.canFill ||
          state.status?.canRetrySignIn) && (
          <div className="panel-actions">
            {choosing && deferButton}
            {runAction && (
              <Button
                size="sm"
                variant={runAction === "pause" ? "tertiary" : "primary"}
                onPress={() => void act(runAction)}
              >
                {runLabels[runAction]}
              </Button>
            )}
            {state.status?.canRetrySignIn && (
              <Button
                size="sm"
                variant="secondary"
                onPress={() => void act("retry-sign-in")}
              >
                改用默认账号并登录
              </Button>
            )}
            {state.status?.canFill &&
              !review &&
              !["working", "submitted"].includes(group) && (
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => void act(recheck ? "resume" : "draft")}
                >
                  {recheck ? "重新检查并继续" : "准备本页回答"}
                </Button>
              )}
          </div>
        )}
        {state.status?.dismissible && (
          <div className="panel-actions">
            {state.status.canRestore && (
              <Button
                size="sm"
                variant="secondary"
                onPress={() => void act("restore")}
              >
                恢复岗位
              </Button>
            )}
            <Button
              size="sm"
              variant="tertiary"
              onPress={() => void act("dismiss")}
            >
              关闭提示
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="popup-hint" data-error="true">
            {error}
          </p>
        )}
      </Card.Content>
      {children && (
        <Card.Footer className="panel-task-footer">{children}</Card.Footer>
      )}
    </Card>
  );
}
