import { useEffect } from "react";
import { useRouter } from "next/navigation";

const FAST_MS = 5_000;
const SLOW_MS = 30_000;
const FAST_FOR_MS = 60_000;

/**
 * Refreshes the page's data while `active`: every 5 s for the first minute, then every 30 s (a
 * throttled backlog can take hours). A tab in the background waits until it is shown again.
 */
export function useLiveRefresh(active: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const startedAt = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      timer = setTimeout(() => {
        if (!document.hidden) router.refresh();
        schedule();
      }, Date.now() - startedAt < FAST_FOR_MS ? FAST_MS : SLOW_MS);
    }
    schedule();
    return () => clearTimeout(timer);
  }, [active, router]);
}
