// Run transitions and the non-replayable navigation latch.
// `adopted` runs once the run's next click changed, so a pending review shows
// what confirming now does before anyone confirms.
export function adoptNavigation(record, options, note, adopted = () => {}) {
  if (record.action === "fill" && ["next", "submit"].includes(options.action)) {
    record.navigation = {
      action: options.action,
      selector: options.selector,
      target: options.target,
      review: options.review === true,
    };
    record.action = options.action;
    note("auto_navigation_attached", null, options.action);
    adopted();
  }
  return record.task;
}

const transitions = Object.freeze({
  created: ["verifying"],
  verifying: ["filling", "checking", "review"],
  filling: ["scanning", "review"],
  scanning: ["resolving", "writing", "checking", "review"],
  resolving: ["writing", "scanning", "checking", "review"],
  writing: ["resolving", "scanning", "checking", "review"],
  review: ["verifying", "checking"],
  checking: ["scanning", "review", "complete"],
  complete: [],
  blocked: [],
  cancelled: [],
  "navigation-attempted": [],
});
export function createFlow(onTransition = (_from, _to) => {}) {
  let state = "created",
    navigation = null;
  const history = [];
  function enter(next) {
    const before = state;
    state = next;
    history.push({ from: before, to: next });
    if (history.length > 80) history.shift();
    onTransition(before, next);
  }
  function stop(next) {
    if (!transitions[state].length) return false;
    enter(next);
    return true;
  }
  return Object.freeze({
    move(next) {
      if (next === state) return;
      if (!transitions[state].includes(next))
        throw Error(`Invalid fill transition: ${state} -> ${next}`);
      enter(next);
    },
    get state() {
      return state;
    },
    navigate(action) {
      if (
        state !== "checking" ||
        navigation ||
        !["next", "submit"].includes(action)
      )
        throw Error("Navigation cannot be replayed");
      // Journal the attempt before invoking a click. A thrown click or lost
      // acknowledgement is uncertain; it must never reset this latch.
      navigation = action;
      enter("navigation-attempted");
    },
    block: () => stop("blocked"),
    cancel: () => stop("cancelled"),
    snapshot: () => ({
      state,
      navigation,
      history: history.map((entry) => ({ ...entry })),
    }),
  });
}

// A confirmation accepts only the rows seen at click time. Recheck with fresh rows after waits.
export function reviewSelection(nodes, reader, book, reviewShape) {
  const rows = reader.scan(),
    on = (node) => ({
      row: rows.find((item) => item.node === node),
      card: book.peek(node)?.card,
    });
  const accepted = nodes.filter((node) => {
    const { row, card } = on(node);
    return (
      row &&
      card &&
      reviewShape(row) === card.shape &&
      !row.public.invalid &&
      reader.response(row)
    );
  });
  const incomplete = (checkShape = true) => {
    const currentRows = reader.scan();
    return nodes.some((node) => {
      const row = currentRows.find((item) => item.node === node),
        card = book.peek(node)?.card;
      return (
        !row ||
        !card ||
        (checkShape && reviewShape(row) !== card.shape) ||
        row.public.invalid ||
        (!reader.response(row) &&
          (row.public.required || row.public.requiredKnown === false))
      );
    });
  };

  // Re-read ownership after asynchronous checks. Taking over the field revokes
  // permission to renew the previously saved answer, even for the same label.
  function renewals() {
    return accepted.flatMap((node) => {
      const record = book.peek(node);
      return record?.card?.reconfirm &&
        (record.decider === "ai" || record.card.recovered) &&
        !record.taken
        ? [{ node, ...record.card.reconfirm }]
        : [];
    });
  }
  return { rows, accepted, incomplete, renewals };
}

// Decide whether this review can be retired. Only the coordinator may navigate.
export function reviewDisposition(
  state,
  pending,
  canResume,
  incomplete,
  automatic,
) {
  if (state.dialog) return "dialog";
  if (
    canResume &&
    state.rows.some((row) => row.public.required && pending(row))
  )
    return "resume";
  if (incomplete() || state.blockers.length || state.errors.length)
    return automatic ? "hold" : "handoff";
  return "accept";
}
