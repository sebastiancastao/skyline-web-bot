// GET  /api/tasks  -> { tasks, portals, xceleratorLogins }
// POST /api/tasks  multipart form: portalId, action, orderTrackingId,
//                  customerReference, xceleratorLogin, documentType,
//                  disputeReason, notes, file -> { task } (waiting for approval)

import { connection, NextResponse, type NextRequest } from "next/server";
import { errorResponse } from "@/lib/api";
import { CONNECTORS, connectorSummaries } from "@/lib/portals";
import { createTask, listTasks, MAX_TASK_FILE_BYTES } from "@/lib/task-store";
import { TaskError, validateNewTask } from "@/lib/tasks";
import { xceleratorCallersFromEnv } from "@/lib/xcelerator-portal";

export async function GET() {
  // Live data: never prerendered (outside the try so Next's signal isn't caught).
  await connection();
  try {
    return NextResponse.json({
      tasks: await listTasks(),
      portals: connectorSummaries(),
      // Labels only: the passwords never leave the server.
      xceleratorLogins: xceleratorCallersFromEnv().map((c) => c.label),
    });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(request: NextRequest) {
  try {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      throw new TaskError("Send the task as a form.");
    }
    const field = (name: string) => {
      const v = form.get(name);
      return typeof v === "string" ? v : undefined;
    };
    const upload = form.get("file");
    const file = upload instanceof File && upload.size > 0 ? upload : undefined;
    if (file && file.size > MAX_TASK_FILE_BYTES) throw new TaskError("Files can be at most 25 MB.", 413);

    const fields = validateNewTask(
      {
        portalId: field("portalId"),
        action: field("action"),
        orderTrackingId: field("orderTrackingId"),
        customerReference: field("customerReference"),
        xceleratorLogin: field("xceleratorLogin"),
        documentType: field("documentType"),
        disputeReason: field("disputeReason"),
        notes: field("notes"),
      },
      CONNECTORS,
      file && { name: file.name, contentType: file.type || "application/octet-stream", size: file.size },
    );
    const task = await createTask(
      fields,
      file && {
        name: file.name,
        contentType: file.type || "application/octet-stream",
        bytes: Buffer.from(await file.arrayBuffer()),
      },
    );
    return NextResponse.json({ task }, { status: 201 });
  } catch (err) {
    return errorResponse(err);
  }
}
