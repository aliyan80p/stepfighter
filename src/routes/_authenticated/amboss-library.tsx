import { createFileRoute } from "@tanstack/react-router";
import { AmbossLibraryBrowser } from "@/components/amboss-library-browser";

export const Route = createFileRoute("/_authenticated/amboss-library")({
  component: AmbossLibrary,
  head: () => ({
    meta: [
      { title: "Amboss Library — USMLE QBank" },
      { name: "description", content: "Read 7,500+ Amboss medical library articles inside USMLE QBank." },
      { property: "og:title", content: "Amboss Library — USMLE QBank" },
      { property: "og:description", content: "Read 7,500+ Amboss medical library articles inside USMLE QBank." },
    ],
  }),
});

function AmbossLibrary() {
  return <AmbossLibraryBrowser />;
}
