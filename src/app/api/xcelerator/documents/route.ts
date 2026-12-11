// GET /api/xcelerator/documents?login=<label>&order=<111.040926>
//   -> { documents: [{ id, name }] } already attached to the order in Xcelerator.

import { connection, NextResponse, type NextRequest } from "next/server";
import { errorResponse } from "@/lib/api";
import { listOrderDocuments } from "@/lib/order-documents";
import { TaskError } from "@/lib/tasks";

export const maxDuration = 30;

export async function GET(request: NextRequest) {
  // Per request, never prerendered (outside the try so Next's signal isn't caught).
  await connection();
  try {
    const login = request.nextUrl.searchParams.get("login")?.trim();
    const order = request.nextUrl.searchParams.get("order")?.trim();
    if (!login || !order) throw new TaskError("Give the Xcelerator login and order id.");
    return NextResponse.json({ documents: await listOrderDocuments(login, order) });
  } catch (err) {
    return errorResponse(err);
  }
}
