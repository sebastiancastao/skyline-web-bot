// GET /api/tasks/{id} -> { task }

import { NextResponse } from "next/server";
import { errorResponse, type IdContext } from "@/lib/api";
import { getTask } from "@/lib/task-store";
import { TaskError } from "@/lib/tasks";

export async function GET(_request: Request, { params }: IdContext) {
  try {
    const { id } = await params;
    const task = await getTask(id);
    if (!task) throw new TaskError("Task not found.", 404);
    return NextResponse.json({ task });
  } catch (err) {
    return errorResponse(err);
  }
}
