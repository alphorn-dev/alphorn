import { NextResponse, type NextRequest } from "next/server";
import { hasStalledDeliveries } from "@/lib/health";
import { APP_VERSION } from "@/lib/version";

const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  try {
    const stalled = await hasStalledDeliveries();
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
