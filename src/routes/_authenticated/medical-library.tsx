import { createFileRoute } from "@tanstack/react-router";
import { MedicalLibraryBrowser } from "@/components/medical-library-browser";

export const Route = createFileRoute("/_authenticated/medical-library")({
  component: MedicalLibrary,
  head: () => ({
    meta: [
      { title: "Medical Library — USMLE QBank" },
      { name: "description", content: "Browse the USMLE QBank medical library: specialty chapters, illustrated topics and high-yield tables." },
      { property: "og:title", content: "Medical Library — USMLE QBank" },
      { property: "og:description", content: "Browse specialty chapters, illustrated topics and high-yield tables inside USMLE QBank." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
});

function MedicalLibrary() {
  return <MedicalLibraryBrowser />;
}
