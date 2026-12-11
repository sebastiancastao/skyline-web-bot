// A connector that does nothing outside the app: it checks the task, says
// what a real portal connector would do, and succeeds. For trying the
// create -> approve -> run flow before a customer's portal is connected.

import { ACTION_LABELS } from "../tasks";
import type { PortalConnector } from "./types";

export const practiceConnector: PortalConnector = {
  id: "practice",
  name: "Practice portal (sends nothing)",
  description: "Walks through a task without signing in anywhere. Use it to try the flow.",
  kind: "practice",
  actions: ["upload_document", "accept_order", "dispute_order"],
  missingSettings: () => [],
  async run({ task, file, log }) {
    const order = task.customerReference ?? task.orderTrackingId;
    log(`Would sign in to the customer's portal and open order ${order}.`);
    if (task.action === "upload_document") {
      if (!file) return { ok: false, message: "The task's document is missing." };
      log(`Would upload ${file.name} (${task.documentType}, ${Math.ceil(file.size / 1024)} KB).`);
    } else if (task.action === "dispute_order") {
      log(`Would dispute it: ${task.disputeReason}`);
    } else {
      log("Would accept it.");
    }
    return { ok: true, message: `Practice run of "${ACTION_LABELS[task.action]}": nothing was sent.` };
  },
};
