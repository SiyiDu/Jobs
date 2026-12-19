import { CLIENT_PROTOCOL_HEADERS } from "../../../../services/jobs-radar/contracts/client-headers.js";
import { JobsPrivateSession } from "./private-session.js";
import { checkRecoveryPause } from "./recovery-pause.js";
import { publicJobUrl } from "./public-job-url.js";
import { JobsJobMatch } from "./job-match.js";
import { JobsManagementSync } from "./management-sync.js";
import { stableStringify } from "./stable-value.js";
import { UNREVIEWED_ANSWER_PROTOCOL } from "./answer-proof.js";

export function syncRequests({
  serial,
  read,
  write,
  ORIGIN,
  ready,
  submissionUrl,
  cleanUrl,
}) {
  async function profileResult(response, token, fallback, epoch) {
    if (response.status === 503) await checkRecoveryPause(response, epoch);
    // A proxy's HTML error page must not hide expired authentication or turn
    // an unsuccessful request into a successful empty profile response.
    let result;
    try {
      result = await response.json();
    } catch {
      /* handled below */
    }
    if (response.status === 401) {
      let expired = false;
      await serial(async () => {
        const state = await read();
        if (state.profileToken === token) {
          expired = true;
          delete state.profileToken;
          state.error = "个人资料连接已过期，请打开 jobs 网站恢复连接";
          await write(state);
        }
      });
      if (expired)
        await JobsPrivateSession.clear(
          undefined,
          JobsManagementSync?.pendingSnapshot,
          "profile_unauthorized",
        );
      throw Error("个人资料连接已过期，请打开 jobs 网站恢复连接");
    }
    if (!response.ok || result === undefined)
      throw Error(result?.error || fallback);
    return result;
  }
  // Both Profile GETs and the posting lookup (a POST with a private URL in
  // the body) are reads. Never retry an action or cross a connection change.
  async function readJson(path, options, epoch, timeout, retries, decode) {
    for (let attempt = 0; ; attempt++) {
      JobsPrivateSession.assertCurrent(epoch);
      const signal = AbortSignal.timeout(timeout);
      let response;
      try {
        response = await fetch(ORIGIN + path, { ...options, signal });
        JobsPrivateSession.assertCurrent(epoch);
        const result = await decode(response);
        JobsPrivateSession.assertCurrent(epoch);
        return result;
      } catch (error) {
        const transient =
          response?.ok || !response
            ? signal.aborted ||
              ["TimeoutError", "TypeError"].includes(error.name)
            : [408, 500, 502, 503, 504].includes(response.status);
        if (
          attempt >= retries ||
          !transient ||
          error.code === "recovery_application_pause"
        )
          throw error;
        JobsPrivateSession.assertCurrent(epoch);
        await new Promise((resolve) =>
          setTimeout(resolve, 500 * (attempt + 1) + Math.random() * 250),
        );
      }
    }
  }
  async function profileJson(path, method, body, token, fallback, epoch) {
    const options = {
      method,
      credentials: /** @type {const} */ ("omit"),
      headers: {
        ...CLIENT_PROTOCOL_HEADERS,
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    };
    return readJson(
      path,
      options,
      epoch,
      20000,
      method === "GET" ? 2 : 0,
      (response) => profileResult(response, token, fallback, epoch),
    );
  }
  async function profileRequest(payload) {
    const epoch = JobsPrivateSession.epoch;
    await ready;
    const state = await serial(read);
    if (!state.profileToken || state.disabled)
      throw Error("请打开 jobs 网站，连接个人资料同步");
    if (!/^\/api\/extension\/profiles(?:\/[a-f0-9-]{36})?$/.test(payload.path))
      throw Error("Invalid Profile endpoint");
    return profileJson(
      payload.path,
      payload.method || "GET",
      payload.body,
      state.profileToken,
      "资料同步暂时失败，本地资料已保留",
      epoch,
    );
  }
  async function corpusRequest(method, body) {
    const epoch = JobsPrivateSession.epoch;
    await ready;
    const state = await serial(read);
    JobsPrivateSession.assertCurrent(epoch);
    if (!state.profileToken || state.disabled) throw Error("题库同步未连接");
    const response = await fetch(ORIGIN + "/api/extension/corpus", {
      method,
      credentials: "omit",
      headers: {
        ...CLIENT_PROTOCOL_HEADERS,
        "Content-Type": "application/json",
        Authorization: "Bearer " + state.profileToken,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(10000),
    });
    const result = await profileResult(
      response,
      state.profileToken,
      "题库同步暂时失败",
      epoch,
    );
    JobsPrivateSession.assertCurrent(epoch);
    return result;
  }
  async function managementRequest(method, body, selection = undefined) {
    const epoch = JobsPrivateSession.epoch;
    await ready;
    const state = await serial(read);
    if (!state.profileToken || state.disabled)
      throw Error("管理同步未连接，本地数据已保留");
    let query = "applications=0";
    if (method === "GET" && selection) {
      query +=
        "&keys=" +
        encodeURIComponent(selection.keys.join(",")) +
        "&since=" +
        encodeURIComponent(JSON.stringify(selection.since));
    }
    return profileJson(
      "/api/manage/state?" + query,
      method,
      body,
      state.profileToken,
      "管理同步失败，本地数据已保留",
      epoch,
    );
  }
  // Which supported question each field asks. Only the employer's question,
  // its description, section, control and option labels are sent.
  async function recognizeQuestions(fields) {
    const epoch = JobsPrivateSession.epoch;
    await ready;
    const state = await serial(read);
    JobsPrivateSession.assertCurrent(epoch);
    if (!state.profileToken || state.disabled) throw Error("认题服务未连接");
    const response = await fetch(ORIGIN + "/api/manage/question-types", {
      method: "POST",
      credentials: "omit",
      headers: {
        ...CLIENT_PROTOCOL_HEADERS,
        "Content-Type": "application/json",
        Authorization: "Bearer " + state.profileToken,
      },
      body: JSON.stringify({ fields }),
      signal: AbortSignal.timeout(35000),
    });
    const result = await profileResult(
      response,
      state.profileToken,
      "认题暂时失败",
      epoch,
    );
    JobsPrivateSession.assertCurrent(epoch);
    return result;
  }
  async function translateQuestions(selection) {
    const epoch = JobsPrivateSession.epoch;
    await ready;
    const state = await serial(read);
    JobsPrivateSession.assertCurrent(epoch);
    if (!state.profileToken || state.disabled)
      throw Error("个人资料连接不可用");
    return profileJson(
      "/api/manage/answer/translations",
      "POST",
      selection,
      state.profileToken,
      "翻译暂时不可用",
      epoch,
    );
  }
  async function generateAnswer(payload, retryStoredFailure = true) {
    const epoch = JobsPrivateSession.epoch;
    await ready;
    const state = await serial(read);
    JobsPrivateSession.assertCurrent(epoch);
    if (!state.profileToken || state.disabled)
      throw Error("个人资料连接不可用，请打开 jobs 网站恢复连接");
    const {
      profile: unusedProfile,
      responseContext: unusedLegacyContext,
      ...answerRequest
    } = payload;
    if (!answerRequest.profileId || !answerRequest.profileVersion)
      throw Error("本页 Profile 版本不可用，请重新开始填写");
    const body = answerRequest;
    const responseKey = "jobsResponses:" + body.profileId;
    const saved = await chrome.storage.session.get([
      responseKey,
      "jobsManagementBaseV1",
    ]);
    // A completed task predates later person answers. Hash both pending local
    // edits and the server acknowledgement, without storing another answer copy.
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(
        stableStringify([
          state.deviceId,
          body,
          saved[responseKey] ?? [],
          saved.jobsManagementBaseV1?.[responseKey]?.revision ?? 0,
        ]),
      ),
    );
    const key = Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    const task = await serial(async () => {
      JobsPrivateSession.assertCurrent(epoch);
      const tasks =
        /** @type {Record<string,import('./sync-types').AnswerTask>} */ (
          (await chrome.storage.session.get("jobsAnswerTasksV1"))
            .jobsAnswerTasksV1 || {}
        );
      for (const [id, item] of Object.entries(tasks))
        if (Date.now() - item.created > 900000) delete tasks[id];
      const reused = !!tasks[key];
      if (!tasks[key])
        tasks[key] = { id: crypto.randomUUID(), created: Date.now() };
      await chrome.storage.session.set({ jobsAnswerTasksV1: tasks });
      return { ...tasks[key], reused };
    });
    const request = async (method) => {
      for (let attempt = 0; ; attempt++) {
        const active = await serial(read);
        JobsPrivateSession.assertCurrent(epoch);
        if (active.disabled || active.profileToken !== state.profileToken)
          throw Error("个人资料连接已改变，请重新开始");
        let response;
        try {
          response = await fetch(
            ORIGIN +
              "/api/manage/answer/jobs" +
              (method === "GET" ? "?id=" + encodeURIComponent(task.id) : ""),
            {
              method,
              credentials: "omit",
              headers: {
                ...CLIENT_PROTOCOL_HEADERS,
                "Content-Type": "application/json",
                Authorization: "Bearer " + state.profileToken,
                // Old servers ignore these preferences. Resumes need the
                // immediate status to distinguish a previously failed job.
                ...(method === "POST" && !task.reused
                  ? { Prefer: "wait=4" }
                  : {}),
                ...(method === "POST" &&
                body.fields &&
                body.answerProtocol > UNREVIEWED_ANSWER_PROTOCOL
                  ? { "X-Jobs-Translations": "on-demand" }
                  : {}),
              },
              ...(method === "POST"
                ? { body: JSON.stringify({ ...body, requestId: task.id }) }
                : {}),
              signal: AbortSignal.timeout(15000),
            },
          );
        } catch (error) {
          if (attempt >= 2) throw error;
        }
        JobsPrivateSession.assertCurrent(epoch);
        if (response?.status === 503) await checkRecoveryPause(response, epoch);
        // Older servers reject newer request fields before creating an
        // answer task: answer protocol 4 (a rolled-back service, or an
        // extension updated before the release), then the optional
        // whole-form envelope. Each is dropped once, in that order, with the
        // same durable request identity; with protocol 3 a stale saved
        // answer is asked anew.
        if (
          method === "POST" &&
          response?.status === 400 &&
          (body.answerProtocol > UNREVIEWED_ANSWER_PROTOCOL ||
            body.formDocument)
        ) {
          const rejected = await response
            .clone()
            .json()
            .catch(() => null);
          if (rejected?.error === "Invalid request fields") {
            if (body.answerProtocol > UNREVIEWED_ANSWER_PROTOCOL)
              body.answerProtocol = UNREVIEWED_ANSWER_PROTOCOL;
            else {
              body.formContext ??= body.formDocument.fields.map(
                ({ question, answer }) => ({ question, answer }),
              );
              delete body.formDocument;
            }
            continue;
          }
        }
        // The same durable request ID fences provider work. Retry only transient
        // transport failures, never invalid answers or expired authentication.
        if (
          !response ||
          ([408, 429, 502, 503, 504].includes(response.status) && attempt < 2)
        ) {
          await new Promise((resolve) =>
            setTimeout(resolve, 500 * (attempt + 1)),
          );
          continue;
        }
        if (response.status === 404)
          throw Error("回答服务需要更新，已保留当前填写内容");
        return profileResult(
          response,
          state.profileToken,
          "Luna 请求失败，重试会继续同一任务",
          epoch,
        );
      }
    };
    let result = await request("POST");
    const alreadyCompleted = task.reused && result.state === "completed";
    const deadline = Date.now() + 605000;
    while (result.state === "pending" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      result = await request("GET");
    }
    JobsPrivateSession.assertCurrent(epoch);
    const interrupted = result.result?.answers?.some(
      (answer) => answer.interruptionReason === "ai_unavailable",
    );
    // A finished provider failure is retryable even when other fields succeeded.
    // Keep pending tasks durable; retire only this completed request, not a newer retry.
    if (
      result.state === "failed" ||
      (result.state === "completed" && interrupted)
    ) {
      await serial(async () => {
        const tasks =
          /** @type {Record<string,import('./sync-types').AnswerTask>} */ (
            (await chrome.storage.session.get("jobsAnswerTasksV1"))
              .jobsAnswerTasksV1 || {}
          );
        if (tasks[key]?.id === task.id) {
          delete tasks[key];
          await chrome.storage.session.set({ jobsAnswerTasksV1: tasks });
        }
      });
    }
    // Migrate a failure left by an older worker during this explicit request.
    // A pending task that fails now is returned as-is, never silently replayed.
    if (alreadyCompleted && interrupted && retryStoredFailure)
      return generateAnswer(payload, false);
    if (result.state === "completed") return result.result;
    if (result.state === "failed") {
      throw Object.assign(Error(result.result?.error || "Luna 请求失败"), {
        answerUsage: result.result?.answerUsage,
        answerTimings: result.result?.answerTimings,
      });
    }
    if (result.state === "pending")
      throw Error("回答仍在处理中，请稍后重试以恢复同一任务");
    throw Error("Luna 返回的任务状态无效");
  }
  // Which listed job a page belongs to, for Profile binding of pages opened
  // outside the website. Read-only; the URL travels in the body, never a query.
  const resolvingJobs = new Map();
  async function resolveJob(
    url,
    hint,
    { fresh = false, sourceUrl = undefined } = {},
  ) {
    const epoch = JobsPrivateSession.epoch;
    await ready;
    const state = await serial(read);
    JobsPrivateSession.assertCurrent(epoch);
    if (!state.token || state.disabled) return null;
    const body = {
      url: submissionUrl(url),
      ...(sourceUrl ? { embedded_source_url: cleanUrl(sourceUrl) } : {}),
      ...(/^[a-f0-9]{24}$/.test(hint || "") ? { website_job_id: hint } : {}),
    };
    // Submission and navigation checks must observe a new server read, even
    // while an earlier identity lookup is still waiting for its response.
    if (fresh) return resolveJobRequest(body, state.token, epoch);
    // Only overlapping identity reads share a request. Completed results
    // are never cached across runs or connection changes.
    const key = JSON.stringify([epoch, state.token, body]);
    if (resolvingJobs.has(key)) return resolvingJobs.get(key);
    const task = resolveJobRequest(body, state.token, epoch).finally(() => {
      if (resolvingJobs.get(key) === task) resolvingJobs.delete(key);
    });
    resolvingJobs.set(key, task);
    return task;
  }
  async function resolveJobRequest(body, token, epoch) {
    const options = {
      method: "POST",
      credentials: /** @type {const} */ ("omit"),
      headers: {
        ...CLIENT_PROTOCOL_HEADERS,
        "Content-Type": "application/json",
        Authorization: "Bearer " + token,
      },
      body: JSON.stringify(body),
    };
    try {
      return await readJson(
        "/api/extension/resolve",
        options,
        epoch,
        8000,
        1,
        async (response) => {
          await checkRecoveryPause(response, epoch);
          if (!response.ok) throw Error("无法核对岗位和投递记录，请稍后重试");
          return response.json();
        },
      );
    } catch (error) {
      if (error.code === "recovery_application_pause") throw error;
      JobsPrivateSession.assertCurrent(epoch);
      if (error.name === "TimeoutError")
        throw Error("岗位匹配超时，暂时无法核对投递记录，请稍后重试");
      throw error;
    }
  }
  /** @param {string} url @param {string} title @param {string=} hint
   * @param {(()=>Promise<string|undefined>)=} verify */
  async function reportJobTitle(url, title, hint, verify) {
    const epoch = JobsPrivateSession.epoch,
      observedAt = new Date().toISOString();
    await ready;
    const state = await serial(read);
    JobsPrivateSession.assertCurrent(epoch);
    if (state.disabled || !state.token)
      return { ok: false, reason: "disconnected" };
    const safeUrl = publicJobUrl(url);
    if (!safeUrl || !JobsJobMatch.same(safeUrl, url))
      return { ok: false, reason: "identity_unavailable" };
    if (verify) hint = await verify();
    JobsPrivateSession.assertCurrent(epoch);
    const body = {
      url: safeUrl,
      title,
      title_source: "existing_adapter",
      observed_at: observedAt,
      ...(/^[a-f0-9]{24}$/.test(hint || "") ? { website_job_id: hint } : {}),
    };
    const response = await fetch(ORIGIN + "/api/extension/job-title", {
      method: "POST",
      credentials: "omit",
      headers: {
        ...CLIENT_PROTOCOL_HEADERS,
        "Content-Type": "application/json",
        Authorization: "Bearer " + state.token,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    JobsPrivateSession.assertCurrent(epoch);
    await checkRecoveryPause(response, epoch);
    return response.ok
      ? await response.json()
      : { ok: false, reason: "not_accepted" };
  }

  return {
    resolveJob,
    profileRequest,
    corpusRequest,
    managementRequest,
    generateAnswer,
    recognizeQuestions,
    translateQuestions,
    reportJobTitle,
  };
}
