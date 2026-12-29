const STOP = new Set(
  "the and for with that this from what when where which who how are was were does did can you your about have has its into them they will would".split(" ")
);
const EXCERPT = 1200;

export interface Searchable {
  title?: string;
  summary?: string | null;
  content?: string | null;
}

/**
 * The files most relevant to a question, each with the passage around the first match.
 * Rare words weigh more. With no match, the order given (newest first) is kept.
 */
export function rankFiles<T extends Searchable>(files: T[], question: string, limit = 12): (T & { excerpt: string })[] {
  const terms = [...new Set(question.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter((t) => !STOP.has(t));
  const docs = files.map((f) => ({
    f,
    title: (f.title || "").toLowerCase(),
    summary: (f.summary || "").toLowerCase(),
    content: (f.content || "").toLowerCase(),
  }));
  const weight = terms.map((t) => {
    const found = docs.filter((d) => d.title.includes(t) || d.summary.includes(t) || d.content.includes(t)).length;
    return Math.log(1 + docs.length / (1 + found));
  });

  return docs
    .map((d, order) => {
      let score = 0;
      let first = -1;
      let rarest = 0;
      terms.forEach((t, i) => {
        const inContent = d.content.split(t, 6).length - 1;
        score += weight[i] * ((d.title.includes(t) ? 5 : 0) + (d.summary.includes(t) ? 2 : 0) + inContent);
        const at = d.content.indexOf(t);
        if (at >= 0 && weight[i] > rarest) { rarest = weight[i]; first = at; }
      });
      return { d, order, score, first };
    })
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map(({ d, first }) => {
      const start = Math.max(0, first - EXCERPT / 4);
      return { ...d.f, excerpt: (d.f.content || "").slice(start, start + EXCERPT) };
    });
}
