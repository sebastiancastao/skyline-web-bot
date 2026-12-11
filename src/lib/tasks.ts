// Portal tasks: one thing the bot does in one portal for one order, such as
// "upload the BOL of order 111.040926 to the customer's portal". Dispatch
// creates a task, a person approves it, and only then does the bot run it.
//
//   waiting_approval -> approved -> running -> done
//                                           -> failed -> approved (try again)
//   waiting_approval | approved | failed -> cancelled
//
// Pure functions only: the store (task-store.ts) saves tasks and the runner
// (task-runner.ts) runs them.

export const TASK_ACTIONS = ["upload_document", "accept_order", "dispute_order"] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

export const ACTION_LABELS: Record<TaskAction, string> = {
  upload_document: "Upload a document",
  accept_order: "Accept the order",
  dispute_order: "Dispute the order",
};

export const DOCUMENT_TYPES = ["BOL", "POD", "Other"] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export type TaskStatus = "waiting_approval" | "approved" | "running" | "done" | "failed" | "cancelled";

export type TaskFileInfo = { id: string; name: string; contentType: string; size: number };

export type TaskEvent = { at: string; status: TaskStatus; message: string };

export type PortalTask = {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: TaskStatus;
  /** Which portal connector runs it (portals/index.ts). */
  portalId: string;
  action: TaskAction;
  /** Skyline's Xcelerator order id, like 111.040926. */
  orderTrackingId?: string;
  /** The customer's own number for the order in their portal (load, PRO, PO...). */
  customerReference?: string;
  /** For the Xcelerator connector: which XCELERATOR_CALLER_N login to use. */
  xceleratorLogin?: string;
  documentType?: DocumentType;
  file?: TaskFileInfo;
  disputeReason?: string;
  notes?: string;
  /** Last run's outcome. */
  result?: { ok: boolean; message: string; at: string };
  history: TaskEvent[];
};

export type NewTaskInput = {
  portalId?: unknown;
  action?: unknown;
  orderTrackingId?: unknown;
  customerReference?: unknown;
  xceleratorLogin?: unknown;
  documentType?: unknown;
  disputeReason?: unknown;
  notes?: unknown;
};

/** What a connector says about itself; enough to validate a task against it. */
export type ConnectorInfo = {
  id: string;
  name: string;
  actions: readonly TaskAction[];
  needsXceleratorLogin?: boolean;
  needsOrderTrackingId?: boolean;
};

export class TaskError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "TaskError";
  }
}

const TRACKING_ID = /^\d+\.\d{6}$/;
const MAX_TEXT = 2000;

function text(value: unknown, field: string, max = 200): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new TaskError(`${field} must be text.`);
  const v = value.trim();
  if (v.length > max) throw new TaskError(`${field} is too long (at most ${max} characters).`);
  return v || undefined;
}

/**
 * Checks a new task against the connector that will run it, returning the
 * cleaned fields, or throws a TaskError that says what is missing.
 */
export function validateNewTask(
  input: NewTaskInput,
  connectors: readonly ConnectorInfo[],
  file?: { name: string; contentType: string; size: number },
): Omit<PortalTask, "id" | "createdAt" | "updatedAt" | "status" | "history" | "file" | "result"> {
  const portalId = text(input.portalId, "Portal");
  const connector = connectors.find((c) => c.id === portalId);
  if (!connector) throw new TaskError(portalId ? `Unknown portal "${portalId}".` : "Choose a portal.");

  const action = text(input.action, "Action") as TaskAction | undefined;
  if (!action || !TASK_ACTIONS.includes(action)) throw new TaskError("Choose what the bot should do.");
  if (!connector.actions.includes(action)) {
    throw new TaskError(`${connector.name} can't "${ACTION_LABELS[action].toLowerCase()}" yet.`);
  }

  const orderTrackingId = text(input.orderTrackingId, "Xcelerator order");
  if (orderTrackingId && !TRACKING_ID.test(orderTrackingId)) {
    throw new TaskError(`"${orderTrackingId}" isn't an Xcelerator order id (like 111.040926).`);
  }
  const customerReference = text(input.customerReference, "Customer reference");
  if (connector.needsOrderTrackingId && !orderTrackingId) {
    throw new TaskError(`${connector.name} needs the Xcelerator order id.`);
  }
  if (!orderTrackingId && !customerReference) {
    throw new TaskError("Give the Xcelerator order id or the customer's reference for the order.");
  }

  const xceleratorLogin = text(input.xceleratorLogin, "Xcelerator login");
  if (connector.needsXceleratorLogin && !xceleratorLogin) {
    throw new TaskError(`${connector.name} needs the Xcelerator login to use.`);
  }

  let documentType: DocumentType | undefined;
  if (action === "upload_document") {
    documentType = text(input.documentType, "Document type") as DocumentType | undefined;
    if (!documentType || !DOCUMENT_TYPES.includes(documentType)) {
      throw new TaskError("Choose the document type (BOL, POD or Other).");
    }
    if (!file) throw new TaskError("Attach the document to upload.");
  }
  // Accept and dispute may also carry a file: supporting paperwork.

  const disputeReason = text(input.disputeReason, "Dispute reason", MAX_TEXT);
  if (action === "dispute_order" && !disputeReason) {
    throw new TaskError("Say why the order is disputed.");
  }

  return {
    portalId: connector.id,
    action,
    orderTrackingId,
    customerReference,
    xceleratorLogin,
    documentType,
    disputeReason: action === "dispute_order" ? disputeReason : undefined,
    notes: text(input.notes, "Notes", MAX_TEXT),
  };
}

const NEXT: Record<"approve" | "cancel" | "start" | "finish" | "fail", { from: TaskStatus[]; to: TaskStatus }> = {
  approve: { from: ["waiting_approval", "failed"], to: "approved" },
  cancel: { from: ["waiting_approval", "approved", "failed"], to: "cancelled" },
  start: { from: ["approved"], to: "running" },
  finish: { from: ["running"], to: "done" },
  fail: { from: ["running"], to: "failed" },
};

export type TaskStep = keyof typeof NEXT;

const STATUS_WORDS: Record<TaskStatus, string> = {
  waiting_approval: "waiting for approval",
  approved: "approved",
  running: "running",
  done: "done",
  failed: "failed",
  cancelled: "cancelled",
};

const STEP_WORDS: Record<TaskStep, string> = {
  approve: "approved",
  cancel: "cancelled",
  start: "run",
  finish: "finished",
  fail: "marked failed",
};

export function statusLabel(status: TaskStatus): string {
  return STATUS_WORDS[status];
}

/** The task after a step, or a TaskError (409) when the step isn't allowed now. */
export function applyStep(task: PortalTask, step: TaskStep, message: string, now = new Date()): PortalTask {
  const rule = NEXT[step];
  if (!rule.from.includes(task.status)) {
    throw new TaskError(`This task is ${STATUS_WORDS[task.status]}, so it can't be ${STEP_WORDS[step]}.`, 409);
  }
  const at = now.toISOString();
  return {
    ...task,
    status: rule.to,
    updatedAt: at,
    result:
      step === "finish" || step === "fail" ? { ok: step === "finish", message, at } : task.result,
    history: [...task.history, { at, status: rule.to, message }],
  };
}
