// src/proxy.ts
// Voor elke pagina (niet voor /api en statische bestanden): basic auth tijdens de pilot, en headers
// tegen indexeren en tegen het doorgeven van de URL (harde regel 10).
// /api/jobs/nightly heeft een eigen secret (CRON_SECRET) en valt hierbuiten.

import { NextResponse, type NextRequest } from "next/server";
import { checkBasicAuth } from "@/src/lib/dashboard/auth";

export function proxy(request: NextRequest) {
  const result = checkBasicAuth(request.headers.get("authorization"));
  const res =
    result === "notConfigured"
      ? new NextResponse("Dashboard niet geconfigureerd (DASHBOARD_USER/DASHBOARD_PASSWORD ontbreken).", { status: 503 })
      : result === "unauthorized"
        ? new NextResponse("Aanmelden vereist.", {
          status: 401,
          headers: { "WWW-Authenticate": 'Basic realm="Ditto", charset="UTF-8"' },
        })
        : NextResponse.next();
  res.headers.set("X-Robots-Tag", "noindex, nofollow");
  res.headers.set("Referrer-Policy", "no-referrer");
  return res;
}

export const config = {
  // Alles behalve /api, statische bestanden en afbeeldingen van Next.js, en bestanden uit public/.
  matcher: ["/((?!api/|_next/static|_next/image|.*\\.(?:png|svg|ico|jpg|jpeg|webp)$).*)"],
};
