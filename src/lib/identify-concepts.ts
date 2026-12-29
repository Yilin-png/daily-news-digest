import type { Concept } from "@/lib/concepts";
import type { Edition } from "@/lib/news";
import type { Study } from "@/lib/study";

/**
 * 知识库规则：自主识别概念并创立链接，覆盖已经收录的每一期，不只处理新稿。
 *
 * 识别对象是报道里被明确下定义的中文术语，写法为：
 * 「术语」（英文）、所谓术语——即、所谓术语，即、即术语（英文），
 * 或标点后紧跟「术语——即」。
 * 同一英文释义、同一缩写，或只差一个字且首尾相同的中文写法，并成一条。
 * 至少三期各自下过定义，且现有词条的名称和别名都覆盖不到时，创立词条。
 * 词条再挂到标题、正文或深度学习里出现该名称或别名的每一篇报道。
 */
export const MIN_DEFINED_EDITIONS = 3;

type Gloss = {
  term: string;
  date: string;
  phrases: string[];
  abbrs: string[];
  definition: string;
};

const QUOTED_ENGLISH = /[「“"]([\u4e00-\u9fff]{4,10})[」”"][（(]([^）)]*[A-Za-z][^）)]*)[）)]/g;
const SUOWEI_DASH = /所谓([\u4e00-\u9fff]{4,10})(?:（([^）)]*)）)?——即([^。\n]{2,48})/g;
const SUOWEI_COMMA = /所谓([\u4e00-\u9fff]{4,10})，即([^。\n]{2,80})/g;
const JI_ENGLISH = /即([\u4e00-\u9fff]{4,10})（([^）)]*[A-Za-z][^）)]*)）/g;
const BREAK_DASH = /(?:^|[^\u4e00-\u9fff])([\u4e00-\u9fff]{4,8})(?:（([^）)]*)）)?——即([^。\n]{2,48})/g;

function latinBits(raw: string | undefined): { phrases: string[]; abbrs: string[] } {
  const phrases: string[] = [];
  const abbrs: string[] = [];
  if (!raw) return { phrases, abbrs };
  for (const part of raw.split(/[，,、]/)) {
    const text = part.replace(/\s+/g, " ").trim();
    if (!text || !/[A-Za-z]/.test(text)) continue;
    if (/^[A-Za-z]{2,8}$/.test(text) && text === text.toUpperCase()) abbrs.push(text);
    else if (/[a-z]/.test(text)) phrases.push(text);
  }
  return { phrases, abbrs };
}

function cleanDefinition(raw: string | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/\s+/g, "")
    .replace(/^[，,：:]+/, "")
    .replace(/——.*$/, "")
    .replace(/[，,；;].*$/, "")
    .slice(0, 42);
}

function editionText(edition: Edition): string {
  const studyBits = Object.values(edition.studies).flatMap((study: Study) => [
    ...study.background,
    ...study.timeline.flatMap((item) => [item.time, item.event]),
    ...study.questions,
  ]);
  return [
    edition.highlight,
    ...edition.articles.flatMap((article) => [article.title, ...article.paragraphs]),
    ...studyBits,
  ].join("\n");
}

function pushGloss(found: Gloss[], date: string, term: string, english: string | undefined, definition: string | undefined) {
  if (term.length < 4) return;
  const bits = latinBits(english);
  found.push({ term, date, phrases: bits.phrases, abbrs: bits.abbrs, definition: cleanDefinition(definition) });
}

export function extractGlosses(edition: Edition): Gloss[] {
  const text = editionText(edition);
  const found: Gloss[] = [];
  for (const re of [QUOTED_ENGLISH, SUOWEI_DASH, JI_ENGLISH, BREAK_DASH]) {
    re.lastIndex = 0;
    for (const match of text.matchAll(re)) {
      const english = match[2] && /[A-Za-z]/.test(match[2]) ? match[2] : undefined;
      pushGloss(found, edition.date, match[1], english, match[3]);
    }
  }
  SUOWEI_COMMA.lastIndex = 0;
  for (const match of text.matchAll(SUOWEI_COMMA)) {
    pushGloss(found, edition.date, match[1], undefined, match[2]);
  }
  return found;
}

function trimToShorterGloss(glosses: Gloss[]): Gloss[] {
  const terms = [...new Set(glosses.map((gloss) => gloss.term))];
  return glosses.map((gloss) => {
    const inner = terms
      .filter((term) => term.length >= 4 && term.length < gloss.term.length && gloss.term.endsWith(term))
      .sort((a, b) => b.length - a.length)[0];
    return inner ? { ...gloss, term: inner } : gloss;
  });
}

function nearVariant(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) !== 1) return false;
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a];
  return longer.startsWith(shorter.slice(0, 2)) && longer.endsWith(shorter.slice(-2));
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function coveredBySeed(term: string, seed: Concept[]): boolean {
  for (const concept of seed) {
    for (const label of [concept.name, ...concept.aliases]) {
      if (label.length < 4) continue;
      if (label === term || label.includes(term) || term.includes(label)) return true;
    }
  }
  return false;
}

function clusterGlosses(glosses: Gloss[]): Gloss[][] {
  const parent = glosses.map((_, index) => index);
  const find = (index: number): number => {
    let cursor = index;
    while (parent[cursor] !== cursor) cursor = parent[cursor];
    return cursor;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };
  for (let i = 0; i < glosses.length; i += 1) {
    for (let j = i + 1; j < glosses.length; j += 1) {
      const left = glosses[i];
      const right = glosses[j];
      const sameEnglish = left.phrases.some((phrase) =>
        right.phrases.some((other) => other.toLowerCase() === phrase.toLowerCase()),
      );
      const sameAbbr = left.abbrs.some((abbr) => right.abbrs.includes(abbr));
      if (left.term === right.term || nearVariant(left.term, right.term) || sameEnglish || sameAbbr) {
        union(i, j);
      }
    }
  }
  const groups = new Map<number, Gloss[]>();
  glosses.forEach((gloss, index) => {
    const root = find(index);
    const list = groups.get(root) ?? [];
    list.push(gloss);
    groups.set(root, list);
  });
  return [...groups.values()];
}

function chooseName(group: Gloss[]): string {
  const counts = new Map<string, Set<string>>();
  for (const gloss of group) {
    const dates = counts.get(gloss.term) ?? new Set<string>();
    dates.add(gloss.date);
    counts.set(gloss.term, dates);
  }
  return [...counts.entries()].sort(
    (a, b) => b[1].size - a[1].size || b[0].length - a[0].length || a[0].localeCompare(b[0], "zh"),
  )[0][0];
}

export function identifyConcepts(seed: Concept[], editions: Edition[]): Concept[] {
  const glosses = trimToShorterGloss(editions.flatMap(extractGlosses));
  const taken = new Set(seed.map((concept) => concept.id));
  const created: Concept[] = [];
  for (const group of clusterGlosses(glosses)) {
    const dates = [...new Set(group.map((gloss) => gloss.date))].sort();
    if (dates.length < MIN_DEFINED_EDITIONS) continue;
    const terms = [...new Set(group.map((gloss) => gloss.term))];
    if (terms.some((term) => coveredBySeed(term, seed))) continue;
    const name = chooseName(group);
    for (const gloss of glosses) {
      if (terms.includes(gloss.term) || coveredBySeed(gloss.term, seed)) continue;
      const tail = name.slice(-4);
      const head = name.slice(0, 2);
      const sameMechanism =
        gloss.definition.includes(name) ||
        (tail.length === 4 && gloss.definition.includes(tail) && gloss.term.startsWith(head));
      if (sameMechanism) terms.push(gloss.term);
    }
    const phrases = [...new Set(group.flatMap((gloss) => gloss.phrases))];
    const abbrs = [...new Set(group.flatMap((gloss) => gloss.abbrs))];
    const definitions = new Map<string, string>();
    for (const gloss of group) {
      if (!gloss.definition || definitions.has(gloss.definition)) continue;
      definitions.set(gloss.definition, gloss.date);
    }
    const definitionBits = [...definitions.entries()].slice(0, 3).map(([text, date]) => `${date}：${text}`);
    const english = phrases[0];
    let id = english ? slug(english) : "";
    if (!id || taken.has(id)) {
      const base = id || "concept";
      let n = 2;
      while (!id || taken.has(id)) {
        id = `${base}-${n}`;
        n += 1;
      }
    }
    taken.add(id);
    const aliases = [...new Set([name, ...terms, ...phrases, ...abbrs])];
    const summary = definitionBits.length
      ? definitionBits
          .map((bit) => bit.slice(bit.indexOf("：") + 1))
          .join("；")
          .slice(0, 80)
      : `${name}在已收录报道中被反复下定义。`;
    const englishSentence = [
      english ? `英文作 ${english}` : "",
      abbrs.length ? `缩写 ${abbrs.join("、")}` : "",
    ]
      .filter(Boolean)
      .join("，");
    const detail = [
      `各期对「${name}」的定义有：${definitionBits.join("；")}。`,
      englishSentence ? `${englishSentence}。` : "",
      terms.filter((term) => term !== name).length
        ? `同一概念的其他写法包括${terms.filter((term) => term !== name).join("、")}。`
        : "",
      `词条由识别规则从全部 ${editions.length} 期中建立，并链到写有这些说法的报道。`,
    ]
      .filter(Boolean)
      .join("");
    created.push({ id, name, category: "概念", aliases, summary, detail });
  }
  return created.sort((a, b) => a.id.localeCompare(b.id));
}

function aliasIndexes(text: string, alias: string): number[] {
  if (!alias) return [];
  if (/^[A-Za-z0-9]+$/.test(alias)) {
    const re = new RegExp(`(?<![A-Za-z0-9])${alias}(?![A-Za-z0-9])`, "g");
    return [...text.matchAll(re)].map((match) => match.index ?? 0);
  }
  const indexes: number[] = [];
  let from = 0;
  while (from <= text.length) {
    const index = text.indexOf(alias, from);
    if (index < 0) break;
    indexes.push(index);
    from = index + alias.length;
  }
  return indexes;
}

/** Longest label that is actually this concept, not a clipped prefix or a two-character alias glued to the next word. */
export function matchingAlias(
  text: string,
  concept: Pick<Concept, "name" | "aliases">,
): { alias: string; index: number } | null {
  const labels = [...new Set([concept.name, ...concept.aliases])].filter((alias) => alias.length > 0);
  labels.sort((a, b) => b.length - a.length);
  for (const alias of labels) {
    for (const index of aliasIndexes(text, alias)) {
      const longerAtSameSpot = labels.some(
        (other) => other.length > alias.length && other.startsWith(alias) && text.startsWith(other, index),
      );
      if (longerAtSameSpot) continue;
      const clipped = labels.some(
        (other) => other.length > alias.length && other.startsWith(alias) && !text.startsWith(other, index),
      );
      if (clipped && alias !== concept.name) continue;
      if (alias.length <= 2 && alias !== concept.name) {
        const next = text.codePointAt(index + alias.length);
        if (next !== undefined && next >= 0x4e00 && next <= 0x9fff) continue;
      }
      return { alias, index };
    }
  }
  return null;
}

export function articleMentionsConcept(
  text: string,
  concept: Pick<Concept, "name" | "aliases">,
): boolean {
  return matchingAlias(text, concept) !== null;
}
