import { AlertCircle, CheckCircle2 } from "lucide-react";

export type AdminStatus = { kind: "ok" | "err"; text: string } | null;

export const ADMIN_SOURCE_FILTERS = [
  { value: "", label: "All sources" },
  { value: "main", label: "UWorld Main" },
  { value: "AMB_main", label: "AMBOSS Main" },
  { value: "AMB_HY", label: "AMBOSS High-Yield" },
  { value: "NBME", label: "NBME Forms" },
  { value: "SA", label: "UWSA" },
  { value: "CMS", label: "CMS Forms" },
] as const;

export function getAdminSourceFilters(qbankId: number | null) {
  if (qbankId === 3) {
    return [
      { value: "", label: "All sources" },
      { value: "main", label: "UWorld Main" },
      { value: "AMB_main", label: "AMBOSS Main" },
      { value: "SA", label: "UWSA" },
    ];
  }
  if (qbankId === 2) {
    return [
      { value: "", label: "All sources" },
      { value: "main", label: "UWorld Main" },
      { value: "AMB_main", label: "AMBOSS Main" },
      { value: "AMB_HY", label: "AMBOSS High-Yield" },
      { value: "NBME", label: "NBME Forms" },
      { value: "SA", label: "UWSA" },
    ];
  }
  return [...ADMIN_SOURCE_FILTERS];
}

export function AdminStatusBanner({
  status,
  onDismiss,
}: {
  status: AdminStatus;
  onDismiss: () => void;
}) {
  if (!status) return null;
  return (
    <div
      className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
        status.kind === "ok"
          ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
          : "border-destructive/30 bg-destructive/10 text-destructive"
      }`}
    >
      <div className="flex items-center gap-2">
        {status.kind === "ok" ? (
          <CheckCircle2 className="h-4 w-4 shrink-0" />
        ) : (
          <AlertCircle className="h-4 w-4 shrink-0" />
        )}
        <span>{status.text}</span>
      </div>
      <button type="button" onClick={onDismiss} className="text-xs underline shrink-0">
        Dismiss
      </button>
    </div>
  );
}
