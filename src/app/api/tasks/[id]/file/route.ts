// GET /api/tasks/{id}/file -> the task's document, to check before approving.

import { errorResponse, type IdContext } from "@/lib/api";
import { getTask, getTaskFile } from "@/lib/task-store";
import { TaskError } from "@/lib/tasks";

export async function GET(_request: Request, { params }: IdContext) {
  try {
    const { id } = await params;
    const task = await getTask(id);
    if (!task) throw new TaskError("Task not found.", 404);
    if (!task.file) throw new TaskError("This task has no document.", 404);
    const file = await getTaskFile(task.file);
    if (!file) throw new TaskError("The task's document is no longer stored.", 404);
    // PDFs and images open in the browser; anything else downloads.
    const inline = /^(application\/pdf|image\/(png|jpeg|gif|bmp))$/i.test(file.contentType);
    return new Response(new Uint8Array(file.bytes), {
      headers: {
        "Content-Type": inline ? file.contentType : "application/octet-stream",
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}
