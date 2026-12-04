import { JobsTabProfiles } from "../src/custom/tab-profiles.js";
import { greenhouseCareerPostingHint } from "../src/custom/greenhouse-hosted-form.js";

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.status !== "complete" || !/^https:\/\//.test(tab.url || ""))
    return;
  void (async () => {
    const postingHint = greenhouseCareerPostingHint(tab.url);
    if (!postingHint && !(await JobsTabProfiles.candidate(tab))) return;
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: !postingHint },
      files: ["custom/runtime-bundle.js"],
    });
  })().catch(() => {});
});
