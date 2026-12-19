import { fieldOutcome, outcomeReason, takenBy } from "./field-outcome.js";
import { JobsControlFields } from "./control-fields.js";

// One store per document. Consumers see the outcome without a reference to the writer.
export function createFieldLedgers(note, trace) {
  const ledgers = new WeakMap(),
    roots = new Set();
  // A field outlives its element; the scanner owns that rule (JobsControlFields.follow).
  const fieldKey = (row) => JobsControlFields.fieldKey(row);

  const holds = (row, node) => row.node === node || !!row.group?.includes(node);
  // A shadow control still belongs to the form containing its host.
  const inScope = (root, node) => {
    if (!root) return true;
    for (let current = node; current; current = current.getRootNode?.().host) {
      if (current === root || root.contains(current)) return true;
    }
    return false;
  };
  // The run's field ledger: one record per field (the scanner's canonical node).
  // A field has at most one decider, the layer whose value it holds; a layer
  // that cannot match or keep its value abstains and the next layer (AI, then
  // the person) decides instead.
  //   state    open | claimed | decided | abstained | omitted
  //   decider  binding:<name> | rule | saved | ai | remote | user | agent
  //   reason   why the field was left (field-outcome.js code), or null
  //   from     the automatic decider the person or AI operator replaced
  //   revision changes on every claim or takeover; a writer lands its result
  //            only on the claim it started with
  //   taken    the page's operator edited the field on the page itself
  //   ruled    the rules were asked         aiTried  sent to AI and not obsolete
  //   hint     the rules' decision, for reading the field's options later
  //   confirm  a missing explicit fact requires review of an AI proposal
  //   card     {shape} while the field is on the review card
  //   questionType, theme, profileField
  //            which question the rules judged the field to ask (a
  //            question-types.json id), its Profile theme and the Profile
  //            field read; the review lists key answers from them
  function ledger(root) {
    const records = new Map(),
      takenNodes = new WeakMap();
    const scan = () =>
      JobsControlFields.create(root.ownerDocument || root, () => root).scan();
    const create = (node, key = null) => {
      const record = {
        node,
        key,
        entryScope: JobsControlFields.entryScope(node),
        state: "open",
        decider: null,
        ruled: false,
        hint: null,
        aiTried: false,
        confirm: false,
        card: null,
        revealedBy: null,
        reason: null,
        from: null,
        revision: 0,
        taken: false,
        questionType: null,
        theme: null,
        profileField: null,
      };
      records.set(node, record);
      return record;
    };
    function known(node) {
      const record = records.get(node);
      // Reusing the exact input element for a confirmed new entry is a new
      // field. Ordinary re-renders keep their entry and its decider guard.
      if (
        record &&
        node.isConnected &&
        record.entryScope !== JobsControlFields.entryScope(node)
      ) {
        records.delete(node);
        return null;
      }
      return record;
    }
    // A record whose element the page replaced moves to its field's new row
    // (same question and type, not already recorded). Ambiguity moves nothing.
    function followAll(rows) {
      const missing = new Map();
      for (const record of records.values()) {
        if (!record.node.isConnected && record.key)
          missing.set(
            record.key,
            missing.has(record.key) ? null : { record, row: null },
          );
      }
      if (!missing.size) return;
      for (const row of rows) {
        const key = fieldKey(row),
          match = missing.get(key);
        if (!match) continue;
        if (match.row) missing.delete(key);
        else match.row = row;
      }
      for (const match of missing.values()) {
        if (!match?.row || records.has(match.row.node)) continue;
        const { record, row } = match;
        records.delete(record.node);
        record.node = row.node;
        records.set(row.node, record);
        note("auto_field_followed", row.node, record.decider || record.state);
      }
    }
    // The record of the field that holds this node, following a re-render.
    function find(node, rows) {
      const existing = known(node);
      if (existing) return { record: existing, node };
      rows ??= scan();
      followAll(rows);
      // A radio member or a binding's wrapper maps to the row that owns it.
      const matches = rows.filter(
        (row) => holds(row, node) || node.contains?.(row.node),
      );
      const row = matches.length === 1 ? matches[0] : null,
        canonical = row?.node || node;
      return { record: known(canonical) || null, node: canonical, row };
    }
    const book = {
      root,
      // What this run's writes cost (timing diagnostics).
      stats: { writes: 0, ms: 0, heldMs: 0, scans: 0 },
      firstWriteAt: undefined,
      // A lookup scans only when an earlier record may have lost its element.
      peek(node) {
        const existing = known(node);
        if (existing) return existing;
        if (![...records.values()].some((record) => !record.node.isConnected))
          return null;
        return find(node).record;
      },
      entry: (row) => book.peek(row.node) || create(row.node, fieldKey(row)),
      get(node) {
        const found = find(node);
        return (
          found.record ||
          create(found.node, found.row ? fieldKey(found.row) : null)
        );
      },
      carded: () => [...records.values()].filter((record) => record.card),
      claim(node, decider, { replace = false } = {}) {
        const record = book.get(node);
        // The person may always replace an automatic answer.
        if (
          decider !== "user" &&
          !(["remote", "agent", "page-tool"].includes(decider) && replace) &&
          ["claimed", "decided"].includes(record.state)
        ) {
          note(
            "auto_duplicate_decider",
            record.node,
            record.decider + " -> " + decider,
          );
          throw Error("A field already has a decider: " + record.decider);
        }
        record.state = "claimed";
        record.decider = decider;
        record.revision++;
        return record;
      },
      decide(node, decider) {
        const record = book.get(node);
        if (
          decider === "rule" ||
          decider === "saved" ||
          decider?.startsWith("binding:")
        )
          book.firstWriteAt ??= Date.now();
        record.state = "decided";
        record.decider = decider;
        record.reason = null;
        trace(record.node, {
          decider,
          source: decider,
          result: "decided",
        });
      },
      abstain(node, decider, reason) {
        const record = book.get(node);
        record.state = "abstained";
        record.decider = decider;
        record.reason = outcomeReason(reason) || "other";
        // A failed write does not make a later answer uncertain. The next
        // writer must still keep its value; AI and missing-fact review decide
        // confirmation independently of this past failure.
        note(
          "auto_decider_abstained",
          record.node,
          decider + ": " + String(reason || "").slice(0, 120),
        );
      },
      // The page's operator (the person or an AI operator) is editing this
      // field on the page itself. The field is theirs for the rest of the
      // run: a pending writer stops on it and later automatic answers skip
      // it. A replaced automatic decision stays as `from`. A node inside a
      // field (a widget's inner input or option) belongs to that field; a
      // control no reader lists is not a field and is ignored.
      take(node, by) {
        let record = known(node) || takenNodes.get(node);
        if (!record?.node.isConnected) {
          const rows = scan();
          followAll(rows);
          let row = null;
          for (let current = node; current && !row;) {
            row = rows.find((item) => holds(item, current)) || null;
            current = current.parentNode || current.host || null;
          }
          if (!row) return null;
          record = known(row.node) || create(row.node, fieldKey(row));
          takenNodes.set(node, record);
        }
        if (record.taken && record.decider === by) return record;
        if (
          ["claimed", "decided"].includes(record.state) &&
          !takenBy(record.decider)
        )
          record.from = record.decider;
        record.state = "decided";
        record.decider = by;
        record.reason = null;
        record.revision++;
        record.taken = true;
        note("auto_field_taken", record.node, by);
        return record;
      },
      // The field is left to the person for this reason, unless its
      // operator already took it over.
      leave(row, reason) {
        const record = book.entry(row);
        if (record.taken) return false;
        record.reason = outcomeReason(reason) || "other";
        note("auto_needs_input", record.node, reason);
        return true;
      },
      // An answer layer chose not to answer the field.
      omit(row, detail, reason) {
        const record = book.entry(row);
        if (record.taken) return false;
        note("auto_field_omitted", record.node, detail);
        record.state = "omitted";
        record.reason = outcomeReason(reason);
        return true;
      },
      taken: (node) => book.peek(node)?.taken === true,
      handedOver: () => [...records.values()].some((record) => record.taken),
      outcome: (node) => fieldOutcome(book.peek(node)),
      // Automatic and agent answers are not saved again as the person's own
      // answers, including a field whose element the page has since replaced.
      answered() {
        if ([...records.values()].some((record) => !record.node.isConnected))
          followAll(scan());
        return new Set(
          [...records.values()]
            .filter(
              (record) =>
                known(record.node) === record &&
                record.state === "decided" &&
                record.decider !== "user",
            )
            .map((record) => record.node),
        );
      },
    };
    ledgers.set(root, book);
    roots.add(root);
    return book;
  }
  const ledgerFor = (root) => ledgers.get(root) || null;
  // The outcome of the field holding this node, from the ledger of the live
  // form that contains it. A field no run has touched is open.
  function outcome(node) {
    for (const root of roots) {
      if (!root.isConnected || !ledgers.has(root)) {
        roots.delete(root);
        continue;
      }
      if (inScope(root, node)) return ledgers.get(root).outcome(node);
    }
    return fieldOutcome(null);
  }
  function answered(root) {
    return ledgerFor(root)?.answered() || new Set();
  }
  return {
    ledger,
    ledgerFor,
    outcome,
    answered,
    inScope,
    fieldKey,
    holds,
    release: (root) => {
      roots.delete(root);
      return ledgers.delete(root);
    },
  };
}
