// What every portal connector looks like. One connector per portal: it knows
// how to sign in there and do the actions it lists.
//
// To add a customer's portal, copy practice.ts, give it the portal's id and
// name, list the actions it supports, and do the work in run() (with the
// Playwright browser for portals that have no API). Then add it to index.ts.

import type { ConnectorInfo, PortalTask } from "../tasks";
import type { StoredFile } from "../task-store";

export type ConnectorContext = {
  task: PortalTask;
  /** The task's document, when it has one. */
  file?: StoredFile;
  /** A line for the task's history, shown to dispatch. */
  log: (message: string) => void;
};

export type ConnectorResult = { ok: boolean; message: string };

export type PortalConnector = ConnectorInfo & {
  description: string;
  /** "practice" connectors send nothing anywhere; they show the flow works. */
  kind: "live" | "practice";
  /** Settings it needs before it can run, e.g. the portal's login. */
  missingSettings: () => string[];
  run: (ctx: ConnectorContext) => Promise<ConnectorResult>;
};
