import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { APP_VERSION } from "@/lib/version";

// Monitors time out at ~10 s; a hung database must still answer 503 well before that.
const DB_TIMEOUT_MS = 2000;
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET() {
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise<never>((_, reject) => setTimeout(reject, DB_TIMEOUT_MS, new Error("timeout")).unref()),
    ]);
    return NextResponse.json({ status: "ok", version: APP_VERSION }, { headers: NO_STORE });
  } catch {
    return NextResponse.json({ status: "error", version: APP_VERSION }, { status: 503, headers: NO_STORE });
  }
}
