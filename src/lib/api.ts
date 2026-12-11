// Small helpers shared by the API routes. Server-only.

import { NextResponse } from "next/server";
import { TaskError } from "./tasks";
import { OrderDocumentError } from "./order-documents";

/** A JSON error response: known errors keep their status and message, others are 500. */
export function errorResponse(err: unknown): NextResponse {
  if (err instanceof TaskError || err instanceof OrderDocumentError) {
    return NextResponse.json({ error: err.message }, { status: err.status });
  }
  console.error(err);
  const message = err instanceof Error ? err.message : String(err);
  return NextResponse.json({ error: `Something went wrong: ${message}` }, { status: 500 });
}



export type IdContext = { params: Promise<{ id: string }> };
