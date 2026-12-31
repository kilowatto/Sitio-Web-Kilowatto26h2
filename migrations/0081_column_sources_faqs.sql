-- Las columnas alcanzan a las investigaciones en SEO y GEO.
--
-- Hasta hoy una columna publicaba solo Article JSON-LD. Una investigación publica además
-- FAQPage (lo que un motor de respuestas cita), Dataset (las gráficas como datos reusables) y
-- una lista de fuentes con su semáforo de confianza y su liga corta para medir el clic.
--
-- La diferencia dejó de tener sentido: las columnas ya tienen gráficas estructuradas
-- (column_charts, migración 0079) y las cuatro piezas de diciembre vienen con fuentes y
-- marcadores de confianza escritos a mano por Esteban. Faltaba dónde guardarlos.

-- Mismo esquema que investigacion_sources, incluida la liga corta: cada fuente citada se vuelve
-- un kilowatto.com/r/xxxx, así que se puede medir qué fuente de qué columna genera clics.
CREATE TABLE column_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  column_id INTEGER NOT NULL REFERENCES columns(id),
  position INTEGER NOT NULL,
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  confidence TEXT NOT NULL DEFAULT 'green',
  short_link_id INTEGER REFERENCES short_links(id)
);

CREATE INDEX idx_column_sources_column ON column_sources(column_id, position);

-- FAQPage es la pieza de GEO: es lo que hace que una AI Overview pueda citar la columna
-- respondiendo la pregunta que alguien escribió. Visible en la página además de en el schema,
-- por la misma razón que en investigaciones: un motor confía más en datos estructurados que
-- coinciden con lo que el lector ve.
CREATE TABLE column_faqs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  column_id INTEGER NOT NULL REFERENCES columns(id),
  position INTEGER NOT NULL DEFAULT 0,
  question TEXT NOT NULL,
  answer_html TEXT NOT NULL
);

CREATE INDEX idx_column_faqs_column ON column_faqs(column_id, position);

-- Resumen propio para la meta description y para el resumen de la tarjeta. Hasta ahora se
-- derivaba cortando el cuerpo, que produce descripciones que empiezan a media frase.
ALTER TABLE columns ADD COLUMN summary TEXT;
