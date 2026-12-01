/**
 * Publish gate for generated posts: blocks secrets, private terms and wrong frontmatter.
 *
 * Usage: bun scripts/auto-blog/scan.ts <post.md> [<post.md> ...]
 * Exit codes: 0 = clean, 1 = findings (printed without the matched secret value).
 */
import { readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename } from "node:path";
import { loadConfig, SECRET_PATTERNS } from "./shared.ts";

const config = loadConfig();
const findings: string[] = [];

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

function frontmatterValue(frontmatter: string, key: string): string | undefined {
  const match = new RegExp(`^${key}:\\s*(.+)$`, "m").exec(frontmatter);
  return match?.[1]?.trim().replace(/^["']|["']$/g, "");
}

for (const path of process.argv.slice(2)) {
  const text = readFileSync(path, "utf8");
  const name = basename(path);

  for (const { name: pattern, re } of SECRET_PATTERNS) {
    for (const match of text.matchAll(re)) {
      findings.push(`${path}:${lineOf(text, match.index)} ${pattern}`);
    }
  }

  const lower = text.toLowerCase();
  const privateTerms = [...config.blockedTerms, homedir(), `/home/${userInfo().username}`];
  for (const term of privateTerms) {
    const index = lower.indexOf(term.toLowerCase());
    if (index !== -1) findings.push(`${path}:${lineOf(text, index)} blocked term`);
  }

  if (!/^\d{4}-\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name)) {
    findings.push(`${path} filename must match YYYY-MM-slug.md`);
  }
  const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1];
  if (frontmatter === undefined) {
    findings.push(`${path} missing frontmatter`);
    continue;
  }
  const expectedLocale = path.includes("/de/") ? "de" : "en";
  const expected: Record<string, string> = {
    locale: expectedLocale,
    category: "tech",
    draft: "false",
    translationSlug: name.replace(/\.md$/, ""),
  };
  for (const [key, value] of Object.entries(expected)) {
    if (frontmatterValue(frontmatter, key) !== value) findings.push(`${path} frontmatter ${key} must be ${value}`);
  }
  if (/^(?:devtoId|hashnodeId|sticky|cover):/m.test(frontmatter)) {
    findings.push(`${path} frontmatter contains a field auto-posts must not set`);
  }
}

if (findings.length > 0) {
  console.error(findings.join("\n"));
  process.exit(1);
}
console.log("scan clean");
