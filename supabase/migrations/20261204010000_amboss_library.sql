-- Amboss medical library: index rows in the database, cleaned article HTML in the
-- private "amboss-library" storage bucket (articles are too large for the database).
CREATE TABLE IF NOT EXISTS public.amboss_library_docs (
  id integer PRIMARY KEY,
  lc text NOT NULL, -- same article can sit under several topics
  title text NOT NULL,
  plain text,
  image_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.amboss_library_toc (
  id integer PRIMARY KEY,
  name text NOT NULL,
  doc_id integer,
  parent_id integer,
  leaf integer
);
CREATE INDEX IF NOT EXISTS amboss_library_toc_parent_idx ON public.amboss_library_toc(parent_id);
CREATE INDEX IF NOT EXISTS amboss_library_docs_lc_idx ON public.amboss_library_docs(lc);
CREATE INDEX IF NOT EXISTS amboss_library_docs_title_idx ON public.amboss_library_docs (lower(title));

ALTER TABLE public.amboss_library_docs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.amboss_library_toc ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.amboss_library_docs, public.amboss_library_toc TO authenticated;

DROP POLICY IF EXISTS "Entitled users can read amboss library docs" ON public.amboss_library_docs;
CREATE POLICY "Entitled users can read amboss library docs" ON public.amboss_library_docs
  FOR SELECT TO authenticated
  USING ((array_length(public.effective_qbank_access(auth.uid()), 1) > 0) OR public.has_role(auth.uid(), 'admin'::public.app_role));
DROP POLICY IF EXISTS "Entitled users can read amboss library toc" ON public.amboss_library_toc;
CREATE POLICY "Entitled users can read amboss library toc" ON public.amboss_library_toc
  FOR SELECT TO authenticated
  USING ((array_length(public.effective_qbank_access(auth.uid()), 1) > 0) OR public.has_role(auth.uid(), 'admin'::public.app_role));

DROP POLICY IF EXISTS "Entitled users can read amboss library files" ON storage.objects;
CREATE POLICY "Entitled users can read amboss library files" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'amboss-library' AND ((array_length(public.effective_qbank_access(auth.uid()), 1) > 0) OR public.has_role(auth.uid(), 'admin'::public.app_role)));
