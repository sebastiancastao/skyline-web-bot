// POST /api/tasks/{id}/approve   waiting for approval (or failed) -> approved
// POST /api/tasks/{id}/cancel    -> cancelled
// POST /api/tasks/{id}/run       approved -> running -> done | failed
// Each answers { task }.

import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api";
import { runTask } from "@/lib/task-runner";
import { updateTask } from "@/lib/task-store";
import { applyStep, TaskError } from "@/lib/tasks";

// Signing in to a portal with a browser can take a while.
export const maxDuration = 60;

type StepContext = { params: Promise<{ id: string; step: string }> };

export async function POST(_request: Request, { params }: StepContext) {
  try {
    const { id, step } = await params;
    if (step === "approve") {
      return NextResponse.json({ task: await updateTask(id, (t) => applyStep(t, "approve", "Approved.")) });
    }
    if (step === "cancel") {
      return NextResponse.json({ task: await updateTask(id, (t) => applyStep(t, "cancel", "Cancelled.")) });
    }
    if (step === "run") {
      return NextResponse.json({ task: await runTask(id) });
    }
    throw new TaskError(`Unknown step "${step}".`, 404);
  } catch (err) {
    return errorResponse(err);
  }
}
