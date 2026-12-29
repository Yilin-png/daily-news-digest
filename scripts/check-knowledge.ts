import { concepts, identifiedConcepts, seedConcepts } from "../src/lib/concepts";
import { articleConceptIds, extractRefs, getStudy } from "../src/lib/knowledge";
import { articleMentionsConcept, extractGlosses, MIN_DEFINED_EDITIONS } from "../src/lib/identify-concepts";
import { allArticles, editions } from "../src/lib/news";

const ids = new Set(concepts.map((c) => c.id));
const errors: string[] = [];
const refRe = /\[\[([a-z0-9-]+)(?:\|[^\]]+)?\]\]/g;
const refsIn = (text: string) => [...text.matchAll(refRe)].map((m) => m[1]);

if (ids.size !== concepts.length) errors.push("存在重复的概念 id");
if (new Set(editions.map((edition) => edition.date)).size !== editions.length) {
  errors.push("存在重复的日期");
}

for (const c of concepts) {
  for (const ref of refsIn(c.detail)) {
    if (!ids.has(ref)) errors.push(`概念 ${c.id} 的 detail 引用了不存在的 ${ref}`);
  }
}

for (const article of allArticles) {
  const study = getStudy(article);
  const label = `${article.date}/${article.id}`;
  if (!study) {
    // Brief items are headline and standfirst only. Full articles still need a study.
    if (!article.brief) errors.push(`文章 ${label} 缺少深度学习内容`);
    continue;
  }
  for (const term of study.terms) if (!ids.has(term)) errors.push(`文章 ${label} 的术语 ${term} 不存在`);
  for (const paragraph of study.background) {
    for (const ref of refsIn(paragraph)) {
      if (!ids.has(ref)) errors.push(`文章 ${label} 背景引用了不存在的 ${ref}`);
    }
  }
  const linked = new Set([...study.terms, ...study.background.flatMap(extractRefs)]);
  const blob = [
    article.title,
    ...article.paragraphs,
    ...study.background,
    ...study.timeline.map((item) => item.event),
    ...study.questions,
  ].join("\n");
  for (const concept of concepts) {
    if (linked.has(concept.id) || !articleMentionsConcept(blob, concept)) continue;
    errors.push(`文章 ${label} 提到了「${concept.name}」，正文和深度学习却没有链接`);
  }
}

const used = new Set(allArticles.flatMap((article) => articleConceptIds(article)));

const glossDates = new Map<string, Set<string>>();
for (const edition of editions) {
  for (const gloss of extractGlosses(edition)) {
    const dates = glossDates.get(gloss.term) ?? new Set<string>();
    dates.add(edition.date);
    glossDates.set(gloss.term, dates);
  }
}
const seedLabels = seedConcepts.flatMap((concept) => [concept.name, ...concept.aliases]);
function seedCovers(term: string): boolean {
  return seedLabels.some(
    (label) => label.length >= 4 && (label === term || label.includes(term) || term.includes(label)),
  );
}
for (const [term, dates] of glossDates) {
  if (dates.size < MIN_DEFINED_EDITIONS || seedCovers(term)) continue;
  const produced = identifiedConcepts.some(
    (concept) => concept.name === term || concept.aliases.includes(term),
  );
  if (!produced) {
    errors.push(
      `术语「${term}」在 ${dates.size} 期里被下了定义，识别规则却没有建成词条`,
    );
  }
}
for (const concept of identifiedConcepts) {
  if (seedConcepts.some((seed) => seed.id === concept.id || seed.name === concept.name)) {
    errors.push(`识别词条 ${concept.id} 被写进了种子词条，应变为规则产出`);
  }
  const linked = allArticles.filter((article) => articleConceptIds(article).includes(concept.id));
  if (linked.length === 0) errors.push(`识别词条 ${concept.name} 没有挂到任何报道`);
}

const orphans = concepts.filter(
  (c) => !used.has(c.id) && !concepts.some((other) => refsIn(other.detail).includes(c.id)),
);

console.log(
  `概念 ${concepts.length} 个（识别新建 ${identifiedConcepts.length}：${identifiedConcepts.map((concept) => concept.name).join("、") || "无"}），期数 ${editions.length}，文章 ${allArticles.length} 篇`,
);
if (orphans.length) console.log(`无任何反向链接的概念：${orphans.map((c) => c.id).join(", ")}`);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("所有双向链接均有效");
