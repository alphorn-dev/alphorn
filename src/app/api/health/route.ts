import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { APP_VERSION } from "@/lib/version";

// Monitors time out at ~10 s; a hung database must still answer 503 well before that.
const DB_TIMEOUT_MS = 2000;
// A delivery no worker picked up within this long means the worker is down or stuck.
// updatedAt as well: a rate-limited backlog keeps resetting its rows to PENDING, attempts 0.
const STALLED_AFTER_MS = 5 * 60_000;
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  try {
    const before = new Date(Date.now() - STALLED_AFTER_MS);
    const stalled = await Promise.race([
      prisma.$queryRaw`SELECT 1`.then(() =>
        prisma.delivery.findFirst({
          where: { status: "PENDING", attempts: 0, createdAt: { lt: before }, updatedAt: { lt: before } },
          select: { id: true },
        }),
      ),
      new Promise<never>((_, reject) => setTimeout(reject, DB_TIMEOUT_MS, new Error("timeout")).unref()),
    ]);
    const deliveries = stalled ? "stalled" : "ok";
    // Plain monitors assert status == ok; only ?deep=1 turns a stalled queue into a 503.
    const deep = request.nextUrl.searchParams.get("deep") === "1";
    return NextResponse.json(
      { status: "ok", version: APP_VERSION, deliveries },
      { status: deep && stalled ? 503 : 200, headers: NO_STORE },
    );
  } catch {
    return NextResponse.json({ status: "error", version: APP_VERSION }, { status: 503, headers: NO_STORE });
  }
}
