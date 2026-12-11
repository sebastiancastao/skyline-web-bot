// Skyline's own Xcelerator: attaches the task's document to the order, through
// the ClientPortal's order window (order-documents.ts, the same code the
// Query Brain's web agent uses). The customer's logins see it there too.
//
// Needs XCELERATOR_CALLER_N_USERNAME / _PASSWORD (and optionally _NAME); the
// task names which of those logins to use.

import { attachDocumentToOrder, ORDER_DOCUMENT_TYPES } from "../order-documents";
import { xceleratorCallersFromEnv } from "../xcelerator-portal";
import type { PortalConnector } from "./types";

export const xceleratorConnector: PortalConnector = {
  id: "xcelerator",
  name: "Xcelerator (Skyline)",
  description: "Attaches the document to the order in Xcelerator, where the customer can see it.",
  kind: "live",
  actions: ["upload_document"],
  needsXceleratorLogin: true,
  needsOrderTrackingId: true,
  missingSettings: () =>
    xceleratorCallersFromEnv().length ? [] : ["XCELERATOR_CALLER_1_USERNAME", "XCELERATOR_CALLER_1_PASSWORD"],
  async run({ task, file, log }) {
    if (!file) return { ok: false, message: "The task's document is missing." };
    if (!task.orderTrackingId || !task.xceleratorLogin) {
      return { ok: false, message: "The task needs the Xcelerator order id and login." };
    }
    const type = file.contentType.split(";")[0].trim().toLowerCase();
    if (!ORDER_DOCUMENT_TYPES[type]) {
      return { ok: false, message: "Xcelerator only accepts PDF, JPG, PNG, GIF and BMP files." };
    }
    log(`Signing in to Xcelerator as ${task.xceleratorLogin} and attaching ${file.name}.`);
    const { added, documents } = await attachDocumentToOrder({
      callerLabel: task.xceleratorLogin,
      orderTrackingId: task.orderTrackingId,
      fileName: file.name,
      contentType: type,
      bytes: file.bytes,
    });
    return {
      ok: true,
      message: added
        ? `Attached to order ${task.orderTrackingId} as "${added.name}". The order now has ${documents.length} document(s).`
        : `Xcelerator accepted the upload for order ${task.orderTrackingId}, but it doesn't show in the order's list yet.`,
    };
  },
};
