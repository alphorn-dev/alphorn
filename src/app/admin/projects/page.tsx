import { requireInstanceAdmin } from "@/lib/auth/server";
import { LIST_LIMIT, searchProjects, searchTermSchema } from "@/lib/admin/queries";
import { isBillingEnabled } from "@/lib/billing/paddle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProjectsTable } from "./projects-table";

export const dynamic = "force-dynamic";

export default async function AdminProjectsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  await requireInstanceAdmin();
  const q = searchTermSchema.parse((await searchParams).q);
  const projects = await searchProjects(q);

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
      <form className="flex max-w-md gap-2">
        <Input name="q" defaultValue={q} placeholder="Search by name, slug or id" autoFocus />
        <Button type="submit">Search</Button>
      </form>
      <ProjectsTable
        showPlan={isBillingEnabled()}
        rows={projects.map((p) => ({
          id: p.id,
          name: p.name,
          slug: p.slug,
          plan: p.plan,
          members: p._count.members,
          createdAt: p.createdAt,
        }))}
      />
      {projects.length === LIST_LIMIT && (
        <p className="text-sm text-muted-foreground">Showing the newest {LIST_LIMIT}. Search to narrow.</p>
      )}
    </div>
  );
}
