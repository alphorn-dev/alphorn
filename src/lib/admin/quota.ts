// Cross-tenant read for the instance admin overview. Import only from src/app/admin/.
import { projectsNearLimit, type NearLimitProject } from "@/lib/billing/near-limit";

const SHOWN = 20;
// ponytail: candidate cap. With more than 200 projects above the coarse threshold, those with
// the lowest window totals are dropped even if their own limit is small; raise the cap or move
// the per-period sum into one SQL query when that happens.
const CANDIDATES = 200;

/** Top projects by share of their message quota. Empty when billing is off. */
export async function getProjectsNearLimit(): Promise<NearLimitProject[]> {
  return (await projectsNearLimit(CANDIDATES)).slice(0, SHOWN);
}
