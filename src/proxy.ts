// App login: every page and API route needs a username and password (HTTP
// Basic auth, so the browser shows its own sign-in box).
//
//   APP_LOGIN_USERNAME / APP_LOGIN_PASSWORD
//
// Without them the app is open locally (development), but on Vercel it refuses
// every request rather than run unprotected: the bot signs in to Xcelerator
// and to customer portals with Skyline's logins.

import { NextResponse, type NextRequest } from "next/server";
import { basicAuthMatches } from "@/lib/basic-auth";

export function proxy(request: NextRequest) {
  const username = process.env.APP_LOGIN_USERNAME?.trim();
  const password = process.env.APP_LOGIN_PASSWORD;
  if (!username || !password) {
    if (process.env.VERCEL) {
      return new NextResponse(
        "Login is not configured: set APP_LOGIN_USERNAME and APP_LOGIN_PASSWORD.",
        { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } },
      );
    }
    return NextResponse.next();
  }

  if (basicAuthMatches(request.headers, username, password)) return NextResponse.next();

  return new NextResponse("Login required.", {
    status: 401,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "WWW-Authenticate": 'Basic realm="Skyline Portal Bot", charset="UTF-8"',
    },
  });
}

export const config = {
  // Everything except Next's own static files, which hold no data.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
