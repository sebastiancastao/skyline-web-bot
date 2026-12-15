"use client";

// Dispatch's page: create a portal task, check it, approve it, run it.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ConnectorSummary } from "@/lib/portals";
import {
  ACTION_LABELS,
  DOCUMENT_TYPES,
  statusLabel,
  type PortalTask,
  type TaskAction,
  type TaskStatus,
} from "@/lib/tasks";

type Overview = { tasks: PortalTask[]; portals: ConnectorSummary[]; xceleratorLogins: string[] };

const STATUS_STYLE: Record<TaskStatus, string> = {
  waiting_approval: "bg-amber-100 text-amber-900",
  approved: "bg-sky-100 text-sky-900",
  running: "bg-indigo-100 text-indigo-900",
  done: "bg-emerald-100 text-emerald-900",
  failed: "bg-red-100 text-red-900",
  cancelled: "bg-zinc-200 text-zinc-700",
};

const input =
  "w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100";
const button =
  "rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50";

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (HTTP ${res.status}).`);
  return body as T;
}

export default function Home() {
  const [data, setData] = useState<Overview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      setData(await api<Overview>("/api/tasks"));
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  }, []);

  // First load; later refreshes come from the buttons.
  useEffect(() => {
    let alive = true;
    api<Overview>("/api/tasks").then(
      (overview) => alive && setData(overview),
      (err) => alive && setLoadError(err instanceof Error ? err.message : String(err)),
    );
    return () => {
      alive = false;
    };
  }, []);

  async function step(task: PortalTask, name: "approve" | "run" | "cancel") {
    setBusy(`${task.id}:${name}`);
    setMessage(null);
    try {
      const { task: next } = await api<{ task: PortalTask }>(`/api/tasks/${task.id}/${name}`, { method: "POST" });
      if (name === "run") setMessage({ ok: next.status === "done", text: next.result?.message ?? statusLabel(next.status) });
      await refresh();
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : String(err) });
      await refresh();
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="mx-auto w-full max-w-4xl px-6 py-10">
      <header className="mb-8">
        <h1 className="text-3xl font-bold tracking-tight">Skyline portal bot</h1>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">
          Upload documents to portals, or accept and dispute orders there. Every task waits for a
          person to approve it before the bot does anything.
        </p>
      </header>

      {loadError && (
        <p role="alert" className="mb-6 rounded-md bg-red-50 p-3 text-sm text-red-800">
          Couldn&apos;t load the tasks. {loadError}
          {data && " Showing the last successful refresh."}
        </p>
      )}
      {message && (
        <p className={`mb-6 rounded-md p-3 text-sm ${message.ok ? "bg-emerald-50 text-emerald-900" : "bg-red-50 text-red-800"}`}>
          {message.text}
        </p>
      )}

      {data && (
        <NewTaskForm
          portals={data.portals}
          logins={data.xceleratorLogins}
          onCreated={async () => {
            setMessage({ ok: true, text: "Task created. Check it below and approve it when it's right." });
            await refresh();
          }}
        />
      )}

      <section className="mt-10">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-xl font-semibold">Tasks</h2>
          <button
            className={`${button} border border-zinc-300 dark:border-zinc-700`}
            disabled={refreshing || (!data && !loadError)}
            onClick={() => void refresh()}
          >
            {refreshing ? "Refreshing…" : loadError ? "Try again" : "Refresh"}
          </button>
        </div>
        {!data ? (
          !loadError && <p className="text-sm text-zinc-500">Loading…</p>
        ) : data.tasks.length === 0 ? (
          <p className="text-sm text-zinc-500">No tasks yet.</p>
        ) : (
          <ul className="space-y-3">
            {data.tasks.map((task) => (
              <TaskCard
                key={task.id}
                task={task}
                portal={data.portals.find((p) => p.id === task.portalId)}
                busy={busy}
                onStep={step}
              />
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}

function NewTaskForm({
  portals,
  logins,
  onCreated,
}: {
  portals: ConnectorSummary[];
  logins: string[];
  onCreated: () => Promise<void>;
}) {
  const [portalId, setPortalId] = useState(portals[0]?.id ?? "");
  const portal = portals.find((p) => p.id === portalId);
  const [chosenAction, setAction] = useState<TaskAction>("upload_document");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [formKey, setFormKey] = useState(0);

  const actions = useMemo(() => portal?.actions ?? [], [portal]);
  // A portal that can't do the chosen action falls back to its first one.
  const action = actions.includes(chosenAction) ? chosenAction : (actions[0] ?? chosenAction);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await api("/api/tasks", { method: "POST", body: new FormData(event.currentTarget) });
      setFormKey((k) => k + 1);
      await onCreated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="rounded-lg border border-zinc-200 p-5 dark:border-zinc-800">
      <h2 className="mb-4 text-xl font-semibold">New task</h2>
      <form key={formKey} onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm">
          <span className="mb-1 block font-medium">Portal</span>
          <select name="portalId" className={input} value={portalId} onChange={(e) => setPortalId(e.target.value)}>
            {portals.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          {portal && <span className="mt-1 block text-xs text-zinc-500">{portal.description}</span>}
          {portal && portal.missingSettings.length > 0 && (
            <span className="mt-1 block text-xs text-red-700">
              Not set up yet. Missing: {portal.missingSettings.join(", ")}.
            </span>
          )}
        </label>

        <label className="text-sm">
          <span className="mb-1 block font-medium">What to do</span>
          <select name="action" className={input} value={action} onChange={(e) => setAction(e.target.value as TaskAction)}>
            {actions.map((a) => (
              <option key={a} value={a}>
                {ACTION_LABELS[a]}
              </option>
            ))}
          </select>
        </label>

        <label className="text-sm">
          <span className="mb-1 block font-medium">
            Xcelerator order id{portal?.needsOrderTrackingId ? "" : " (optional)"}
          </span>
          <input name="orderTrackingId" className={input} placeholder="111.040926" />
        </label>

        <label className="text-sm">
          <span className="mb-1 block font-medium">Customer&apos;s reference (load, PRO, PO…)</span>
          <input name="customerReference" className={input} />
        </label>

        {portal?.needsXceleratorLogin && (
          <label className="text-sm">
            <span className="mb-1 block font-medium">Xcelerator login</span>
            <select name="xceleratorLogin" className={input} defaultValue={logins[0] ?? ""}>
              {logins.length === 0 && <option value="">No Xcelerator logins set up</option>}
              {logins.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        )}

        {action === "upload_document" && (
          <label className="text-sm">
            <span className="mb-1 block font-medium">Document type</span>
            <select name="documentType" className={input} defaultValue="BOL">
              {DOCUMENT_TYPES.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
        )}

        <label className="text-sm sm:col-span-2">
          <span className="mb-1 block font-medium">
            Document{action === "upload_document" ? "" : " (optional, supporting paperwork)"}
          </span>
          <input name="file" type="file" accept=".pdf,.png,.jpg,.jpeg,.gif,.bmp" className={input} />
        </label>

        {action === "dispute_order" && (
          <label className="text-sm sm:col-span-2">
            <span className="mb-1 block font-medium">Why it&apos;s disputed</span>
            <textarea name="disputeReason" rows={3} className={input} />
          </label>
        )}

        <label className="text-sm sm:col-span-2">
          <span className="mb-1 block font-medium">Notes (optional)</span>
          <textarea name="notes" rows={2} className={input} />
        </label>

        {error && <p className="text-sm text-red-700 sm:col-span-2">{error}</p>}
        <div className="sm:col-span-2">
          <button type="submit" disabled={saving} className={`${button} bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900`}>
            {saving ? "Saving…" : "Create task"}
          </button>
        </div>
      </form>
    </section>
  );
}

function TaskCard({
  task,
  portal,
  busy,
  onStep,
}: {
  task: PortalTask;
  portal?: ConnectorSummary;
  busy: string | null;
  onStep: (task: PortalTask, step: "approve" | "run" | "cancel") => void;
}) {
  const isBusy = (s: string) => busy === `${task.id}:${s}`;
  const anyBusy = busy?.startsWith(`${task.id}:`) ?? false;
  return (
    <li className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-medium">
            {ACTION_LABELS[task.action]}
            {task.documentType ? ` (${task.documentType})` : ""} · {portal?.name ?? task.portalId}
          </p>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            {task.orderTrackingId && <>Xcelerator order {task.orderTrackingId}</>}
            {task.orderTrackingId && task.customerReference && " · "}
            {task.customerReference && <>Customer ref {task.customerReference}</>}
            {task.xceleratorLogin && <> · as {task.xceleratorLogin}</>}
          </p>
          {task.file && (
            <a className="mt-1 block text-sm text-sky-700 underline" href={`/api/tasks/${task.id}/file`} target="_blank" rel="noreferrer">
              {task.file.name} ({Math.ceil(task.file.size / 1024)} KB)
            </a>
          )}
          {task.disputeReason && <p className="mt-1 text-sm">Dispute: {task.disputeReason}</p>}
          {task.notes && <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">Notes: {task.notes}</p>}
        </div>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS_STYLE[task.status]}`}>
          {statusLabel(task.status)}
        </span>
      </div>

      {task.result && (
        <p className={`mt-3 text-sm ${task.result.ok ? "text-emerald-800" : "text-red-700"}`}>{task.result.message}</p>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {(task.status === "waiting_approval" || task.status === "failed") && (
          <button className={`${button} bg-sky-700 text-white`} disabled={anyBusy} onClick={() => onStep(task, "approve")}>
            {isBusy("approve") ? "Approving…" : task.status === "failed" ? "Approve again" : "Approve"}
          </button>
        )}
        {task.status === "approved" && (
          <button className={`${button} bg-emerald-700 text-white`} disabled={anyBusy} onClick={() => onStep(task, "run")}>
            {isBusy("run") ? "Running…" : "Run now"}
          </button>
        )}
        {(task.status === "waiting_approval" || task.status === "approved" || task.status === "failed") && (
          <button className={`${button} border border-zinc-300 dark:border-zinc-700`} disabled={anyBusy} onClick={() => onStep(task, "cancel")}>
            Cancel
          </button>
        )}
      </div>

      <details className="mt-3 text-xs text-zinc-500">
        <summary className="cursor-pointer">History</summary>
        <ol className="mt-2 space-y-1">
          {task.history.map((e, i) => (
            <li key={i}>
              {new Date(e.at).toLocaleString()} · {statusLabel(e.status)} · {e.message}
            </li>
          ))}
        </ol>
      </details>
    </li>
  );
}
