import { Link } from "@tanstack/react-router";
import { cn } from "@/lib/utils";

/** Switch between the StepFighter library and the Amboss library. */
export function LibrarySourceSwitch({ active }: { active: "stepfighter" | "amboss" }) {
  const base = "flex-1 rounded px-2 py-1 text-center text-[11px] font-semibold transition-colors";
  return (
    <div className="flex rounded-md bg-muted/70 p-0.5" role="tablist" aria-label="Library source">
      <Link to="/medical-library" role="tab" aria-selected={active === "stepfighter"}
        className={cn(base, active === "stepfighter" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}>
        StepFighter Library
      </Link>
      <Link to="/amboss-library" role="tab" aria-selected={active === "amboss"}
        className={cn(base, active === "amboss" ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground")}>
        Amboss Library
      </Link>
    </div>
  );
}
