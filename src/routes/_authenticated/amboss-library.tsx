import { createFileRoute } from "@tanstack/react-router";
import { AmbossLibraryBrowser } from "@/components/amboss-library-browser";

export const Route = createFileRoute("/_authenticated/amboss-library")({
  component: AmbossLibrary,
  head: () => ({
    meta: [
      { title: "Amboss Library — StepFighter" },
      { name: "description", content: "Read 7,500+ Amboss medical library articles inside StepFighter." },
      { property: "og:title", content: "Amboss Library — StepFighter" },
      { property: "og:description", content: "Read 7,500+ Amboss medical library articles inside StepFighter." },
    ],
  }),
});

function AmbossLibrary() {
  return <AmbossLibraryBrowser />;
}
