import { readFileSync, writeFileSync } from "node:fs";
import { concepts } from "../src/lib/concepts";
import { articleMentionsConcept, matchingAlias } from "../src/lib/identify-concepts";
import { extractRefs, getStudy } from "../src/lib/knowledge";
import { editions, type Article } from "../src/lib/news";
import type { Concept } from "../src/lib/concepts";

function matchBracket(src: string, openIndex: number): number {
  const pairs: Record<string, string> = { "{": "}", "[": "]" };
  const stack: string[] = [];
  let quote: string | null = null;
  for (let i = openIndex; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{" || ch === "[") stack.push(pairs[ch]);
    else if (ch === "}" || ch === "]") {
      if (stack.pop() !== ch) throw new Error(`括号不匹配 ${i}`);
      if (stack.length === 0) return i;
    }
  }
  throw new Error(`括号没有闭合 ${openIndex}`);
}

function maskWiki(text: string): string {
  return text.replace(/\[\[[^\]]*\]\]/g, (match) => " ".repeat(match.length));
}

function linkBackground(source: string, conceptsToLink: Concept[]): { text: string; count: number } {
  const masked = maskWiki(source);
  const hits: { id: string; alias: string; index: number }[] = [];
  for (const concept of conceptsToLink) {
    const hit = matchingAlias(masked, concept);
    if (hit) hits.push({ id: concept.id, alias: hit.alias, index: hit.index });
  }
  hits.sort((a, b) => a.index - b.index || b.alias.length - a.alias.length);
  const chosen: typeof hits = [];
  for (const hit of hits) {
    const end = hit.index + hit.alias.length;
    if (chosen.some((item) => hit.index < item.index + item.alias.length && end > item.index)) continue;
    chosen.push(hit);
  }
  let text = source;
  for (const hit of chosen.sort((a, b) => b.index - a.index)) {
    const wrapped = `[[${hit.id}|${hit.alias}]]`;
    text = text.slice(0, hit.index) + wrapped + text.slice(hit.index + hit.alias.length);
  }
  return { text, count: chosen.length };
}

function appendTerms(arraySrc: string, ids: string[]): string {
  const inner = arraySrc.slice(1, -1);
  const quote = inner.includes("'") && !inner.includes('"') ? "'" : '"';
  const existing = [...inner.matchAll(/["']([a-z0-9-]+)["']/g)].map((match) => match[1]);
  const add = ids.filter((id) => !existing.includes(id));
  if (add.length === 0) return arraySrc;
  const multiline = inner.includes("\n");
  const items = [...existing, ...add];
  if (!multiline) return `[${items.map((id) => `${quote}${id}${quote}`).join(", ")}]`;
  const indent = inner.match(/\n(\s+)/)?.[1] ?? "      ";
  const closeIndent = indent.slice(0, Math.max(0, indent.length - 2));
  return `[\n${items.map((id) => `${indent}${quote}${id}${quote},`).join("\n")}\n${closeIndent}]`;
}

function findPropertyArray(studySrc: string, name: string): { start: number; end: number } | null {
  const re = new RegExp(`"?${name}"?\\s*:\\s*\\[`);
  const match = re.exec(studySrc);
  if (!match) return null;
  const start = match.index + match[0].length - 1;
  const end = matchBracket(studySrc, start);
  return { start, end: end + 1 };
}

function articleBlob(article: Article): string {
  const study = getStudy(article);
  return [
    article.title,
    ...article.paragraphs,
    ...(study?.background ?? []),
    ...(study?.timeline.map((item) => item.event) ?? []),
    ...(study?.questions ?? []),
  ].join("\n");
}

const byDate = new Map(editions.map((edition) => [edition.date, edition]));

let termLinks = 0;
let wikiLinks = 0;
const editionsHit = new Set<string>();
const articlesHit = new Set<string>();

for (const edition of editions) {
  const path = `src/lib/editions/${edition.date}.ts`;
  let src = readFileSync(path, "utf8");
  const studiesAt = src.indexOf("export const studies");
  if (studiesAt < 0) throw new Error(`${path} 没有 studies`);
  const objStart = src.indexOf("{", studiesAt);
  const objEnd = matchBracket(src, objStart);
  let body = src.slice(objStart + 1, objEnd);
  const keyRe = /\n  "?(\d+)"?\s*:\s*\{/g;
  const blocks: { id: string; start: number; end: number }[] = [];
  for (const match of body.matchAll(keyRe)) {
    const brace = match.index! + match[0].length - 1;
    blocks.push({ id: match[1], start: brace, end: matchBracket(body, brace) + 1 });
  }
  blocks.sort((a, b) => b.start - a.start);
  for (const block of blocks) {
    const article = byDate.get(edition.date)?.articles.find((item) => item.id === block.id);
    if (!article) continue;
    const study = getStudy(article);
    if (!study) continue;
    const linked = new Set([...study.terms, ...study.background.flatMap(extractRefs)]);
    const mentioned = concepts.filter(
      (concept) => !linked.has(concept.id) && articleMentionsConcept(articleBlob(article), concept),
    );
    if (mentioned.length === 0) continue;
    let studySrc = body.slice(block.start, block.end);
    const background = findPropertyArray(studySrc, "background");
    const inBackground = mentioned.filter((concept) =>
      articleMentionsConcept(study.background.join("\n"), concept),
    );
    if (background && inBackground.length > 0) {
      const slice = studySrc.slice(background.start, background.end);
      const linkedText = linkBackground(slice, inBackground);
      wikiLinks += linkedText.count;
      studySrc = studySrc.slice(0, background.start) + linkedText.text + studySrc.slice(background.end);
    }
    const terms = findPropertyArray(studySrc, "terms");
    if (!terms) throw new Error(`${edition.date}/${block.id} 没有 terms`);
    const nextTerms = appendTerms(
      studySrc.slice(terms.start, terms.end),
      mentioned.map((concept) => concept.id),
    );
    const added =
      [...nextTerms.matchAll(/["']([a-z0-9-]+)["']/g)].length -
      [...studySrc.slice(terms.start, terms.end).matchAll(/["']([a-z0-9-]+)["']/g)].length;
    termLinks += added;
    studySrc = studySrc.slice(0, terms.start) + nextTerms + studySrc.slice(terms.end);
    body = body.slice(0, block.start) + studySrc + body.slice(block.end);
    editionsHit.add(edition.date);
    articlesHit.add(`${edition.date}/${block.id}`);
  }
  const next = src.slice(0, objStart + 1) + body + src.slice(objEnd);
  if (next !== src) writeFileSync(path, next);
}

console.log(
  `新增知识链接 ${termLinks} 条，其中深度学习背景写入 ${wikiLinks} 处；覆盖 ${editionsHit.size} 期、${articlesHit.size} 篇`,
);
