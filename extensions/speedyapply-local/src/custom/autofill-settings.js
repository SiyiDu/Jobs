// One projection for page execution and the popup. Never includes account data.
export function effectiveAutofillSettings(data) {
  return {
    enabled: data.autofillEnabled !== false,
    autofillSettings: {
      // Applications start as soon as their page is recognized unless the
      // person chose to start each one from the side panel.
      autoStart: true,
      autoClickNextPage: false,
      autoSwitchQuickPage: false,
      autoApproveLongDrafts: false,
      autoSubmit: false,
      autoCloseFinishedPages: true,
      ...data.settings?.autofillSettings,
      saveApplications: true,
      saveResponses: true,
    },
  };
}

export function navigationAction(settings, step) {
  if (step === "next" && settings?.autoClickNextPage === true) return "next";
  if (step === "submit" && settings?.autoSubmit === true) return "submit";
  return "fill";
}

// When automation is off the review still needs the intended stopping point.
export function navigationStep(settings, step) {
  return { action: navigationAction(settings, step), stopBefore: step };
}

// A missing footer is worth waiting for only if the person has enabled
// the expected action. Dynamic forms can lead to either action.
export function pendingNavigation(settings, expected = undefined) {
  return {
    action: "fill",
    stopBefore: expected,
    target: undefined,
    pendingNavigation: (expected ? [expected] : ["next", "submit"]).some(
      (step) => navigationAction(settings, step) !== "fill",
    ),
  };
}

export function manualSubmitSettings(settings) {
  return { ...settings, autoSubmit: false };
}
