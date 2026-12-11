// Runs one approved task with its portal's connector. The task is marked
// "running" first (under the task's lock), so a second click can't start it
// again; it then ends "done" or "failed", with the connector's lines in its
// history.
//
// Server-only.

import { connectorFor as defaultConnectorFor } from "./portals";
import type { PortalConnector } from "./portals/types";
import { getTaskFile, updateTask } from "./task-store";
import { applyStep, TaskError, type PortalTask } from "./tasks";

export async function runTask(
  id: string,
  connectorFor: (id: string) => PortalConnector | undefined = defaultConnectorFor,
): Promise<PortalTask> {
  const started = await updateTask(id, (task) => {
    const connector = connectorFor(task.portalId);
    if (!connector) throw new TaskError(`No connector for portal "${task.portalId}".`, 409);
    const missing = connector.missingSettings();
    if (missing.length) throw new TaskError(`${connector.name} isn't set up. Set: ${missing.join(", ")}.`, 409);
    return applyStep(task, "start", `Started in ${connector.name}.`);
  });

  const connector = connectorFor(started.portalId)!;
  const lines: string[] = [];
  let outcome: { ok: boolean; message: string };
  try {
    const file = started.file ? await getTaskFile(started.file) : undefined;
    if (started.file && !file) {
      outcome = { ok: false, message: "The task's document is no longer stored." };
    } else {
      outcome = await connector.run({ task: started, file, log: (m) => lines.push(m) });
    }
  } catch (err) {
    outcome = { ok: false, message: err instanceof Error ? err.message : String(err) };
  }

  return updateTask(id, (task) => {
    const now = new Date();
    const withLines: PortalTask = {
      ...task,
      history: [
        ...task.history,
        ...lines.map((message) => ({ at: now.toISOString(), status: task.status, message })),
      ],
    };
    return applyStep(withLines, outcome.ok ? "finish" : "fail", outcome.message, now);
  });
}
