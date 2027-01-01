import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { generateInvestigacionImage } from "../../../../lib/investigacion-image";

export const prerender = false;

// Editorial images spread through the article body itself (not just cover/chart
// illustrations) -- Esteban, 2026-08-21: "que se vea editorialmente bien... genere
// algo asi como por cada 500 palabras una imagen". Only applied going forward, not
// retroactively to already-published pieces (his call, same conversation). Idempotent:
// a piece whose body already has one of these figures is left alone, so this is safe
// to call more than once (e.g. from approve.ts as a safety net) without duplicating.
const WORDS_PER_IMAGE = 500;
const MARKER_CLASS = "ia-inline-img";

function countWords(html: string): number {
  return html.replace(/<[^>]+>/g, " ").split(/\s+/).filter(Boolean).length;
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

async function withConcurrency<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

// Exported so approve.ts can run this automatically (idempotent -- checks MARKER_CLASS itself,
// safe to call on every approve regardless of whether a piece already has body images).
export async function runGenerateBodyImages(id: number): Promise<{ ok: boolean; inserted: number; note?: string; error?: string }> {
  const row = await env.DB.prepare("SELECT id, title, body_html FROM investigaciones WHERE id = ?").bind(id).first<any>();
  if (!row) return { ok: false, inserted: 0, error: "not found" };

  if (row.body_html.includes(MARKER_CLASS)) {
    return { ok: true, inserted: 0, note: "ya tiene imágenes de cuerpo, no se duplican" };
  }

  // Split on paragraph/heading/chart-placeholder boundaries so an image only ever lands
  // between blocks, never mid-sentence -- each chunk keeps its own tag intact.
  const blocks: string[] = row.body_html.split(/(?=<h2|<!--chart:)|(?<=<\/p>)|(?<=-->)/g).filter((b: string) => b.trim());

  // Greedy min-gap placement (confirmed live 2026-08-21 the earlier even-target version
  // clustered images: short paragraphs near section breaks let two precomputed targets
  // both resolve to nearly-adjacent boundaries). This walks once and only places an image
  // after >=WORDS_PER_IMAGE words have accumulated since the last one, and only right
  // before another real paragraph -- never immediately before an h2/chart placeholder
  // (which would orphan it with nothing to wrap) and never immediately after one (no
  // intro-less image right at the top of a section).
  // Word count accumulates across section boundaries on purpose -- resetting it at every
  // h2 was tried first and nearly killed the feature (confirmed live 2026-08-21: most of
  // this piece's 15 sections are individually under 500 words, so a per-section reset
  // left only 3 of the intended ~17 images placed). The heading/chart-adjacency guards
  // below are what actually keep placement sane, not a word-count reset.
  let currentSectionTitle = "";
  let wordsSinceLastImage = 0;
  const insertions: { afterBlockIndex: number; sectionTitle: string }[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i];
    // The sign-off block (Esteban Rey / X / LinkedIn / Wikidata) marks the end of the
    // narrative -- confirmed live 2026-08-21, an image placed on/after it landed with
    // nothing left to wrap around and visually collided with the radar-comparativo chart,
    // which has no placeholder in body_html at all and is instead appended by [param].astro
    // at a fixed position right after the last segment. Stop considering insertions here.
    if (block.includes("wikidata.org/wiki/Q140672978")) break;
    if (/^<h2/.test(block)) {
      currentSectionTitle = stripTags(block);
      continue;
    }
    wordsSinceLastImage += countWords(block);
    const isParagraphEnd = /<\/p>\s*$/.test(block);
    if (!isParagraphEnd || wordsSinceLastImage < WORDS_PER_IMAGE) continue;

    const next = blocks[i + 1];
    const prev = blocks[i - 1];
    const nextIsHeadingOrChart = next && /^(<h2|<!--chart:)/.test(next);
    const prevWasHeadingOrChart = prev && /^(<h2|<!--chart:)/.test(prev);
    const prevWasImageSpot = prev && insertions.some((ins) => ins.afterBlockIndex === i - 1);
    if (nextIsHeadingOrChart || prevWasHeadingOrChart || prevWasImageSpot) continue;

    insertions.push({ afterBlockIndex: i, sectionTitle: currentSectionTitle });
    wordsSinceLastImage = 0;
  }

  if (insertions.length === 0) {
    return { ok: true, inserted: 0, note: "pieza demasiado corta o sin puntos de párrafo válidos" };
  }

  // Concurrency-limited (not sequential) -- a long piece can need 15+ images, and
  // generating them one at a time risked minutes-long requests (confirmed live
  // 2026-08-21: a sequential run was still going after 30s+ and the request timed out
  // client-side). Same limit/pattern as generate-posts.ts's per-post image generation.
  const results = await withConcurrency(insertions, 4, async (ins, i) => {
    // Deliberately a short THEME phrase (the section heading), never the raw paragraph
    // text -- feeding Gemini a stats-dense excerpt made it render the numbers as garbled
    // infographic-style labels despite explicit "no text" instructions (confirmed live
    // 2026-08-21 on the China section). A clean heading has no digits to be tempted by.
    const prompt =
      `Purely conceptual editorial illustration for a long-form investigative piece titled "${row.title}", ` +
      `for the section: "${ins.sectionTitle}". Abstract visual metaphor only -- absolutely no text, no letters, ` +
      `no numbers, no digits, no charts, no diagrams, no data visualization, no logos, no recognizable people. ` +
      `Clean professional editorial illustration style, warm amber and deep orange color palette, cinematic lighting. ` +
      `Reminder: the image must contain zero writing or numerals of any kind.`;
    const r = await generateInvestigacionImage(prompt);
    // `"error" in r` y no `!r`: con la forma nueva el fallo es un objeto, que es truthy, así que
    // la comprobación vieja habría guardado el objeto de error como si fuera la clave de R2.
    return "key" in r
      ? { afterBlockIndex: ins.afterBlockIndex, r2Key: r.key, float: (i % 2 === 0 ? "left" : "right") as const }
      : null;
  });
  const generated = results.filter((r): r is { afterBlockIndex: number; r2Key: string; float: "left" | "right" } => r !== null);

  if (generated.length === 0) {
    return { ok: false, inserted: 0, error: "image generation failed for all insertion points" };
  }

  let newBodyHtml = "";
  for (let i = 0; i < blocks.length; i++) {
    newBodyHtml += blocks[i];
    const hit = generated.find((g) => g.afterBlockIndex === i);
    if (hit) {
      newBodyHtml += `<figure class="${MARKER_CLASS} ${MARKER_CLASS}--${hit.float}"><img src="/media/${hit.r2Key}?w=500" alt="" loading="lazy" /></figure>`;
    }
  }

  await env.DB.prepare("UPDATE investigaciones SET body_html = ? WHERE id = ?").bind(newBodyHtml, id).run();

  return { ok: true, inserted: generated.length };
}

export const POST: APIRoute = async ({ params, request }) => {
  const url = new URL(request.url);
  const token = url.searchParams.get("token");
  if (token !== env.ADMIN_TOKEN && token !== env.SCRATCH_TOKEN) {
    return new Response("unauthorized", { status: 401 });
  }

  const result = await runGenerateBodyImages(Number(params.id));
  const status = result.error === "not found" ? 404 : result.ok ? 200 : 502;
  return new Response(JSON.stringify(result), { status, headers: { "content-type": "application/json" } });
};
