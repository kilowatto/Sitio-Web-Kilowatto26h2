// Cover/section imagery for "A fondo" pieces uses Gemini ("nano banana"), not
// Recraft like columns -- Esteban's explicit choice, see docs/investigaciones-spec.md.
// Reuses the same Gemini call + R2 storage columns already builds on for Larry's
// brand images, just under its own entry point.
import { generateWithGemini, storeImageBytes } from "./brand-image";
import { generateRecraftImage } from "./recraft-image";

/**
 * Gemini primero, Recraft de respaldo.
 *
 * Con un solo proveedor, una cuota agotada deja la pieza sin portada y sin aviso: eso le pasó a
 * "Cien ataques al día", que se publicó sin imagen porque Gemini respondió 429 y el error se
 * tragaba. Las columnas no lo sufrieron porque usan Recraft, que estaba sano -- o sea que los dos
 * proveedores ya existían en la casa y nadie los había conectado entre sí.
 *
 * Devuelve la clave de R2, o el motivo del fallo para que quien llame pueda avisar en vez de
 * devolver un `false` mudo.
 */
export async function generateInvestigacionImage(
  prompt: string
): Promise<{ key: string } | { error: string }> {
  const bytes = await generateWithGemini(prompt);
  if (bytes) {
    const key = await storeImageBytes(bytes, "image/png");
    if (key) return { key };
  }

  const recraft = await generateRecraftImage(prompt, {
    style: "digital_illustration",
    negativePrompt: "text, letters, words, numbers, watermark, logo, signature, ugly, blurry",
  }).catch(() => null);
  if (recraft) return { key: recraft };

  return { error: "ni Gemini ni Recraft pudieron generar la imagen" };
}

function defaultCoverPrompt(title: string, summary: string | null): string {
  return `Editorial illustration for a deep investigative tech/business piece titled "${title}". ${summary?.slice(0, 300) ?? ""} Conceptual metaphor, no text, no letters, no numbers, no logos, no recognizable people, clean professional editorial illustration style, warm amber and deep orange color palette, sense of investigation and uncovering hidden truth, cinematic lighting.`;
}

function defaultChartPrompt(title: string, description: string | null): string {
  return `Editorial illustration for a data journalism piece, illustrating: "${title}". ${description ?? ""} Conceptual metaphor, no text, no letters, no numbers, no logos, no recognizable people, clean professional editorial illustration style, warm amber and deep orange color palette, cinematic lighting.`;
}

// Backfills whatever imagery is missing -- a cover if the piece doesn't have one,
// and one illustration per chart that doesn't have one yet. Called automatically
// on approve/publish so a piece can never go live without images regardless of
// which path produced it (the 2026-08-21 test piece landed with zero images
// because the ad-hoc assembly process never called generate-cover/
// generate-chart-image at all -- Esteban: "siempre hay que tener imágenes dentro
// del sitio de a fondo con Kilowatto"). Also safe to call by hand any time; it
// only ever fills gaps, never regenerates an image that already exists.
export async function ensureInvestigacionImages(
  env: any,
  investigacionId: number
): Promise<{ coverGenerated: boolean; chartsGenerated: number; errores: string[] }> {
  let coverGenerated = false;
  const errores: string[] = [];

  const row = await env.DB.prepare("SELECT title, summary, cover_r2_key FROM investigaciones WHERE id = ?")
    .bind(investigacionId)
    .first<any>();
  if (row && !row.cover_r2_key) {
    const r = await generateInvestigacionImage(defaultCoverPrompt(row.title, row.summary));
    if ("key" in r) {
      await env.DB.prepare("UPDATE investigaciones SET cover_r2_key = ? WHERE id = ?").bind(r.key, investigacionId).run();
      coverGenerated = true;
    } else {
      errores.push(`portada: ${r.error}`);
    }
  }

  const chartsRes = await env.DB.prepare(
    "SELECT id, title, description FROM investigacion_charts WHERE investigacion_id = ? AND image_r2_key IS NULL"
  )
    .bind(investigacionId)
    .all<any>();

  let chartsGenerated = 0;
  for (const chart of chartsRes.results ?? []) {
    const r = await generateInvestigacionImage(defaultChartPrompt(chart.title, chart.description));
    if ("key" in r) {
      await env.DB.prepare("UPDATE investigacion_charts SET image_r2_key = ? WHERE id = ?").bind(r.key, chart.id).run();
      chartsGenerated++;
    } else if (errores.length < 3) {
      errores.push(`gráfica ${chart.id}: ${r.error}`);
    }
  }

  return { coverGenerated, chartsGenerated, errores };
}
