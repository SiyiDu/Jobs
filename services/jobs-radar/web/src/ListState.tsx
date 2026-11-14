import { Spinner } from "@heroui/react";
import { EmptyState } from "@agile-avocation/ui-pro";

// Every page and list shows waiting the same way: one spinner in the middle.
export function PageSpinner({ label }: { label: string }) {
  return (
    <div className="page-spinner">
      <Spinner aria-label={label} />
    </div>
  );
}

// A list with nothing to show, with an optional hint on how to widen it.
export function ListState({ title, hint }: { title: string; hint?: string }) {
  return (
    <EmptyState className="list-state">
      <EmptyState.Header>
        <EmptyState.Title>{title}</EmptyState.Title>
        {hint && <EmptyState.Description>{hint}</EmptyState.Description>}
      </EmptyState.Header>
    </EmptyState>
  );
}
