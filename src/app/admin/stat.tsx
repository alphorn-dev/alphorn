import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/** A number tile of the admin pages; `alert` colors the value as destructive. */
export function Stat({ label, value, alert }: { label: string; value: React.ReactNode; alert?: boolean }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm font-medium text-muted-foreground">{label}</CardTitle>
      </CardHeader>
      <CardContent className={cn("text-2xl font-semibold tabular-nums", alert && "text-destructive")}>{value}</CardContent>
    </Card>
  );
}
