import { JobsManualAnswer } from "../../../src/custom/manual-answer.js";
import { JobsAnswerMemory } from "../../../src/custom/answer-memory.js";
import { jobsFindAllXPath, jobsFindXPath } from "./dom-controls.js";
// One explicit request control per textarea; the answer service owns cancellation.
export async function jobsMountManualAnswerControls(context, pairs) {
  for (const [fields, label] of pairs)
    for (const node of jobsFindAllXPath(fields)) {
      if (node.dataset.jobsAnswerControl === "true") continue;
      const prompt = jobsFindXPath(label, node)?.textContent?.trim();
      if (!prompt) continue;
      node.dataset.jobsAnswerControl = "true";
      const box = document.createElement("span"),
        button = document.createElement("button"),
        astra = document.createElement("button"),
        everywhere = document.createElement("button"),
        status = document.createElement("span");
      box.dataset.jobsUi = "manual-answer";
      button.type = "button";
      button.textContent = "生成回答";
      astra.type = "button";
      astra.textContent = "用 Astra 写草稿";
      // The person's explicit, default-off choice for the generated answer.
      // Changed after a saved generation, it saves that answer again; a
      // generation that saves nothing leaves the choice unavailable.
      let global = false;
      everywhere.type = "button";
      everywhere.textContent = "以后所有公司都这样答";
      everywhere.setAttribute("aria-pressed", "false");
      const show = (value) => {
        global = value;
        everywhere.setAttribute("aria-pressed", String(global));
        everywhere.textContent = (global ? "✓ " : "") + "以后所有公司都这样答";
      };
      const withdrawn =
        "已改为只用于本公司；之前保存的通用回答请到网站「答过的题」删除";
      everywhere.onclick = (event) => {
        if (!event.isTrusted || everywhere.disabled) return;
        show(!global);
        const changed = JobsManualAnswer.rescope?.(
          node,
          global ? "global" : undefined,
        );
        if (changed)
          status.textContent = global
            ? "已保存为所有公司通用"
            : changed.hadGlobal
              ? withdrawn
              : "已改为只用于本公司";
      };
      status.setAttribute("role", "status");
      box.append(button, everywhere, astra, status);
      node.after(box);
      // After a saved generation the choice is that answer's, as the page's
      // answer memory holds it: withdrawn or made on the review card or in
      // the console, it shows here (naming the website when an
      // all-companies answer was already saved) and the next generation
      // follows it. Before one, it is only the choice for the next generation.
      let generated = false;
      const stopWatching = JobsAnswerMemory?.onScopeChange?.(
        (changed, detail) => {
          if (changed !== node || !generated) return;
          const held = JobsAnswerMemory.scopeOf(node) === "global";
          if (held === global) return;
          show(held);
          if (!global && detail?.hadGlobal) status.textContent = withdrawn;
          else if (!global && status.textContent.includes("所有公司通用"))
            status.textContent = "已改为只用于本公司";
        },
      );
      let request;
      const generate = (control, label, writingModel) => {
        if (request) {
          request.disconnect();
          request = null;
          return;
        }
        everywhere.disabled = false;
        request = JobsManualAnswer.start(node, {
          prompt,
          additionalContext: "",
          writingModel,
          answerScope: () => (global ? "global" : undefined),
          onState: (phase) => {
            control.textContent = phase === "progress" ? "取消生成" : label;
            button.disabled = phase === "progress" && control !== button;
            astra.disabled = phase === "progress" && control !== astra;
            if (phase !== "progress") request = null;
            // A generation cancelled or failed leaves the earlier saved one:
            // the choice is that answer's again, as answer memory holds it.
            if (["idle", "error"].includes(phase) && generated)
              show(JobsAnswerMemory?.scopeOf?.(node) === "global");
          },
          onError: (message) => {
            status.textContent = message;
          },
          onComplete: (_id, result) => {
            status.textContent = result?.held
              ? "已生成，请检查答案；改动、离开此框或点下一步后存为所有公司通用"
              : "已生成，请检查答案";
            request = null;
            generated = !!result?.saved;
            everywhere.disabled = !result?.saved;
          },
        });
      };
      button.addEventListener("click", () => generate(button, "生成回答"));
      astra.addEventListener("click", (event) => {
        if (event.isTrusted) generate(astra, "用 Astra 写草稿", "astra");
      });
      context?.onInvalidated?.(() => {
        stopWatching?.();
        JobsManualAnswer.cancel(node);
        box.remove();
        delete node.dataset.jobsAnswerControl;
      });
    }
}
