import { createFileRoute } from "@tanstack/react-router";
import { MedicalLibraryBrowser } from "@/components/medical-library-browser";

export const Route = createFileRoute("/_authenticated/medical-library")({
  component: MedicalLibrary,
  head: () => ({
    meta: [
      { title: "Medical Library — Medical QBank" },
      { name: "description", content: "Browse the Medical QBank medical library: specialty chapters, illustrated topics and high-yield tables." },
      { property: "og:title", content: "Medical Library — Medical QBank" },
      { property: "og:description", content: "Browse specialty chapters, illustrated topics and high-yield tables inside Medical QBank." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

function MedicalLibrary() {
  return <MedicalLibraryBrowser />;
}
