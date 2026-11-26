-- Coluna normalizada de busca + indice trigram.
-- searchText = lower(unaccent(title + description + merchant)), mantida
-- por trigger. Busca por keywords vira 1 ILIKE por termo (AND) em vez
-- de dezenas de variantes de acento em 3 colunas.
-- Aplicar no pg-site: docker exec -i pg-site psql -U ofertacorador -d ofertacorador < scripts/migration-searchtext.sql

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;

CREATE OR REPLACE FUNCTION ofertacoradar.f_unaccent(text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT unaccent($1) $$;

ALTER TABLE "ofertacoradar"."Product" ADD COLUMN IF NOT EXISTS "searchText" text;

UPDATE "ofertacoradar"."Product"
SET "searchText" = ofertacoradar.f_unaccent(lower(
  coalesce("title",'') || ' ' ||
  coalesce("description",'') || ' ' ||
  coalesce("merchant",'')));

CREATE OR REPLACE FUNCTION ofertacoradar.product_searchtext() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  NEW."searchText" := ofertacoradar.f_unaccent(lower(
    coalesce(NEW."title",'') || ' ' ||
    coalesce(NEW."description",'') || ' ' ||
    coalesce(NEW."merchant",'')));
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS product_searchtext ON "ofertacoradar"."Product";
CREATE TRIGGER product_searchtext
  BEFORE INSERT OR UPDATE OF "title","description","merchant"
  ON "ofertacoradar"."Product"
  FOR EACH ROW EXECUTE FUNCTION ofertacoradar.product_searchtext();

CREATE INDEX IF NOT EXISTS product_searchtext_trgm
  ON "ofertacoradar"."Product" USING gin ("searchText" gin_trgm_ops);
