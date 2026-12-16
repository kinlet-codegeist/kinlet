import { useEffect, useRef, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { Button, Dialog } from "./ui";
import { ErrorNotice, projectError, type UiError } from "./ErrorNotice";
import { Feedback } from "./ProjectUI";
import {
  sourceKey,
  workspaceLimits,
  type CheckpointSummary,
  type DiscoveredSources,
  type MilestoneSource,
  type Scope,
} from "../domain/workspace";
import { workspaceRequest } from "../platform/workspace";

type Selection = { sources: MilestoneSource[]; unavailable: number; revision: number };

export function MilestoneDialog({ onClose, onSaved }: {
  onClose: () => void;
  onSaved: (version: CheckpointSummary) => void;
}) {
  const [selection, setSelection] = useState<Selection>();
  const [name, setName] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [discovered, setDiscovered] = useState<DiscoveredSources>();
  const [finding, setFinding] = useState(false);
  const [searchError, setSearchError] = useState<UiError>();
  const [error, setError] = useState<UiError>();
  const [saving, setSaving] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const pending = useRef<{ key: string; requestId: string; revision?: number }>(null);

  useEffect(() => {
    let active = true;
    workspaceRequest<Selection>("milestoneSources").then(
      (value) => { if (active) setSelection(value); },
      (reason) => { if (active) setError(projectError(reason, "open the snapshot selection")); },
    );
    return () => { active = false; };
  }, []);
  const ready = !!selection;
  useEffect(() => { if (ready) nameInput.current?.focus(); }, [ready]);
  useEffect(() => { if (searchOpen) searchInput.current?.focus(); }, [searchOpen]);

  const sources = selection?.sources ?? [];
  const taskLimit = sources.filter(({ source }) => source.kind === "jira").length >= workspaceLimits.issues;
  const pageLimit = sources.filter(({ source }) => source.kind === "confluence").length >= workspaceLimits.pages;
  const selected = new Set(sources.map(({ source }) => sourceKey(source)));
  const candidates: MilestoneSource[] = discovered ? [
    ...discovered.issues.map(({ id, key, title }) => ({
      source: { kind: "jira" as const, id }, label: key + " · " + title,
    })),
    ...discovered.pages.map(({ id, title }) => ({
      source: { kind: "confluence" as const, id }, label: title,
    })),
  ] : [];
  const results = candidates.filter(({ source, label }) =>
    !selected.has(sourceKey(source)) &&
    (source.kind === "jira" ? !taskLimit : !pageLimit) &&
    label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );

  async function findSources() {
    setSearchOpen(true);
    if (discovered || finding) return;
    setFinding(true);
    setSearchError(undefined);
    try {
      setDiscovered(await workspaceRequest<DiscoveredSources>("discover"));
    } catch (reason) {
      setSearchError(projectError(reason, "find tasks and pages"));
    } finally {
      setFinding(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const label = name.trim();
    if (!selection || !label || !sources.length || saving) return;
    const key = JSON.stringify([label, [...selected].sort()]);
    if (pending.current?.key !== key)
      pending.current = { key, requestId: crypto.randomUUID() };
    const attempt = pending.current;
    setSaving(true);
    setError(undefined);
    try {
      if (attempt.revision === undefined) {
        const scope = await workspaceRequest<Scope>("saveScope", {
          revision: selection.revision,
          issues: sources.filter(({ source }) => source.kind === "jira").map(({ source }) => source.id),
          pages: sources.filter(({ source }) => source.kind === "confluence").map(({ source }) => source.id),
        });
        attempt.revision = scope.revision;
        setSelection((current) => current && { ...current, revision: scope.revision, unavailable: 0 });
      }
      const version = await workspaceRequest<CheckpointSummary>("capture", {
        name: label, requestId: attempt.requestId, scopeRevision: attempt.revision,
      });
      onSaved(version);
    } catch (reason) {
      setError(projectError(reason, "save this snapshot"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog title="Save snapshot" onClose={() => { if (!saving) onClose(); }}>
      {!selection && !error && <Feedback kind="loading">Loading the last selection…</Feedback>}
      {selection && (
        <form className="workspace-form" onSubmit={save}>
          <p>Save your tasks and pages as they are now, so you can compare with them later.</p>
          <label>
            Snapshot name
            <input ref={nameInput} required maxLength={100} value={name} disabled={saving}
              onChange={(event) => setName(event.target.value)} placeholder="Before checkout launch" />
          </label>
          <fieldset className="kx-milestone-sources" disabled={saving}>
            <legend>Included tasks and pages</legend>
            {sources.length ? (
              <ul className="kx-milestone-chips" aria-label="Included tasks and pages">
                {sources.map(({ source, label }) => (
                  <li key={sourceKey(source)}>
                    <span>{label}</span>
                    <button type="button" aria-label={"Remove " + label} onClick={() =>
                      setSelection({ ...selection, sources: sources.filter((item) => sourceKey(item.source) !== sourceKey(source)) })
                    }><X size={14} aria-hidden="true" /></button>
                  </li>
                ))}
              </ul>
            ) : <p>Choose at least one task or page.</p>}
            {selection.unavailable > 0 && <p>Some previously included items are unavailable and will be left out when you save.</p>}
            <div className="kx-actions">
              <Button type="button" disabled={taskLimit && pageLimit} aria-expanded={searchOpen}
                onClick={() => { if (searchOpen) setSearchOpen(false); else void findSources(); }}>
                Add task or page
              </Button>
              {taskLimit && <span className="kx-meta">Limit of {workspaceLimits.issues} tasks reached.</span>}
              {pageLimit && <span className="kx-meta">Limit of {workspaceLimits.pages} pages reached.</span>}
            </div>
            {searchOpen && (
              <div className="workspace-form">
                <label>Find tasks and pages
                  <input ref={searchInput} type="search" value={query}
                    onChange={(event) => setQuery(event.target.value)} />
                </label>
                {finding && <Feedback kind="loading">Finding tasks and pages…</Feedback>}
                {searchError && (
                  <Feedback kind="error"><ErrorNotice error={searchError} />
                    <Button type="button" onClick={() => void findSources()}>Try again</Button>
                  </Feedback>
                )}
                {discovered?.pageError && <p role="status">{discovered.pageError}</p>}
                {discovered && (results.length ? (
                  <ul className="kx-list kx-milestone-results">
                    {results.map((item) => (
                      <li key={sourceKey(item.source)}>
                        <Button type="button" variant="ghost" onClick={() =>
                          setSelection({ ...selection, sources: [...sources, item] })
                        }>Add {item.label}</Button>
                      </li>
                    ))}
                  </ul>
                ) : <p>No matching tasks or pages to add.</p>)}
              </div>
            )}
          </fieldset>
          <Button type="submit" variant="primary" disabled={saving || !name.trim() || !sources.length}>
            {saving ? "Saving…" : "Save snapshot"}
          </Button>
        </form>
      )}
      {error && <Feedback kind="error"><ErrorNotice error={error} /></Feedback>}
    </Dialog>
  );
}
