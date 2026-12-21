import { ixlCareerPage, ixlForm } from "./greenhouse-hosted-form.js";
import { readIxlLocation } from "./ixl-location-state.js";

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.type !== "jobs:greenhouse-ixl-location") return;
  const target =
    sender.id === chrome.runtime.id &&
    sender.tab?.id &&
    sender.documentId &&
    ixlCareerPage(sender.url, true);
  if (!target) return;
  void (async () => {
    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: sender.tab.id, documentIds: [sender.documentId] },
        world: "MAIN",
        func: readIxlLocation,
        args: [ixlForm],
      });
      reply({
        locationVerified:
          result?.documentId === sender.documentId && result.result === true,
      });
    } catch {
      reply({ locationVerified: false });
    }
  })();
  return true;
});
