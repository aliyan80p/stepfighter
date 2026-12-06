import { createFileRoute } from "@tanstack/react-router";
import { AmbossLibraryBrowser } from "@/components/amboss-library-browser";

export const Route = createFileRoute("/_authenticated/amboss-library")({
  component: AmbossLibrary,
  head: () => ({
    meta: [
      { title: "Amboss Library — Medical QBank" },
      { name: "description", content: "Read 7,500+ Amboss medical library articles inside Medical QBank." },
      { property: "og:title", content: "Amboss Library — Medical QBank" },
      { property: "og:description", content: "Read 7,500+ Amboss medical library articles inside Medical QBank." },
    ],
  }),
});

function AmbossLibrary() {
  return <AmbossLibraryBrowser />;
}
