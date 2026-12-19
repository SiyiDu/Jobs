// One observer in the extension's isolated world. Controls own execution.
// The observer receives evidence, never the callback that changes the page.
let observer;
export function observeControls(value) {
  observer = value;
}

export function controlNote(type, node, detail) {
  try {
    observer?.note?.(type, node, detail);
  } catch {}
}

export function controlEvidence(value) {
  try {
    observer?.evidence?.(null, value);
  } catch {}
}

export function controlTrace(node, entry) {
  try {
    observer?.trace?.(node, entry);
  } catch {}
}

export function performControlAction(operation, target, run) {
  let complete;
  try {
    complete = observer?.begin?.(operation, target);
  } catch {}
  if (typeof complete !== "function") return run();
  const finish = (failed) => {
    try {
      complete(failed);
    } catch {}
  };
  let result;
  try {
    result = run();
  } catch (error) {
    finish(true);
    throw error;
  }
  try {
    if (result?.then)
      void result.then(
        () => finish(false),
        () => finish(true),
      );
    else finish(false);
  } catch {}
  return result;
}
