import { describe, expect, it } from "vitest";
import { CONNECTORS } from "@/lib/portals";
import { applyStep, TaskError, validateNewTask, type PortalTask } from "@/lib/tasks";

const PDF = { name: "bol.pdf", contentType: "application/pdf", size: 1000 };

describe("validateNewTask", () => {
  it("accepts an upload to Xcelerator with everything it needs", () => {
    const fields = validateNewTask(
      { portalId: "xcelerator", action: "upload_document", orderTrackingId: " 111.040926 ", xceleratorLogin: "Seb2", documentType: "BOL" },
      CONNECTORS,
      PDF,
    );
    expect(fields).toMatchObject({ portalId: "xcelerator", orderTrackingId: "111.040926", documentType: "BOL" });
  });

  it.each([
    [{ action: "upload_document" }, /Choose a portal/],
    [{ portalId: "nope", action: "upload_document" }, /Unknown portal/],
    [{ portalId: "xcelerator", action: "accept_order", orderTrackingId: "111.040926" }, /can't "accept the order"/],
    [{ portalId: "xcelerator", action: "upload_document", customerReference: "PRO1", xceleratorLogin: "Seb2", documentType: "BOL" }, /needs the Xcelerator order id/],
    [{ portalId: "xcelerator", action: "upload_document", orderTrackingId: "111.040926", documentType: "BOL" }, /needs the Xcelerator login/],
    [{ portalId: "practice", action: "upload_document", orderTrackingId: "12345" }, /isn't an Xcelerator order id/],
    [{ portalId: "practice", action: "accept_order" }, /order id or the customer's reference/],
    [{ portalId: "practice", action: "dispute_order", customerReference: "PRO1" }, /Say why/],
  ])("rejects %j", (input, message) => {
    expect(() => validateNewTask(input, CONNECTORS, PDF)).toThrow(message);
  });

  it("needs a document type and a file to upload", () => {
    const base = { portalId: "practice", action: "upload_document", customerReference: "PRO1" };
    expect(() => validateNewTask(base, CONNECTORS, PDF)).toThrow(/document type/);
    expect(() => validateNewTask({ ...base, documentType: "POD" }, CONNECTORS)).toThrow(/Attach the document/);
  });

  it("keeps the dispute reason only for disputes", () => {
    const accept = validateNewTask(
      { portalId: "practice", action: "accept_order", customerReference: "PRO1", disputeReason: "stale" },
      CONNECTORS,
    );
    expect(accept.disputeReason).toBeUndefined();
  });
});

describe("applyStep", () => {
  const task: PortalTask = {
    id: "t1",
    createdAt: "2026-12-11T10:00:00.000Z",
    updatedAt: "2026-12-11T10:00:00.000Z",
    status: "waiting_approval",
    portalId: "practice",
    action: "accept_order",
    customerReference: "PRO1",
    history: [],
  };

  it("goes waiting -> approved -> running -> done, recording each step", () => {
    const done = applyStep(applyStep(applyStep(task, "approve", "Approved."), "start", "Go."), "finish", "All good.");
    expect(done.status).toBe("done");
    expect(done.result).toMatchObject({ ok: true, message: "All good." });
    expect(done.history.map((e) => e.status)).toEqual(["approved", "running", "done"]);
  });

  it("can't run before approval, or twice", () => {
    expect(() => applyStep(task, "start", "Go.")).toThrow(TaskError);
    const running = applyStep(applyStep(task, "approve", ""), "start", "");
    expect(() => applyStep(running, "start", "")).toThrow(/is running/);
    expect(() => applyStep(running, "cancel", "")).toThrow(/can't be cancelled/);
  });

  it("lets a failed task be approved again", () => {
    const failed = applyStep(applyStep(applyStep(task, "approve", ""), "start", ""), "fail", "Portal down.");
    expect(failed.result).toMatchObject({ ok: false, message: "Portal down." });
    expect(applyStep(failed, "approve", "Retry.").status).toBe("approved");
  });
});
