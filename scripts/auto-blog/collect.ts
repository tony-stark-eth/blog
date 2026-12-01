/**
 * Builds a redacted digest of recent Claude Code sessions for allowlisted projects.
 *
 * Usage: bun scripts/auto-blog/collect.ts --out <file> [--since <ISO timestamp>]
 * Exit codes: 0 = digest written, 3 = not enough material, 1 = error.
 */
import { createReadStream } from "node:fs";
import { readdir, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expandHome, isRecord, loadConfig, redact } from "./shared.ts";

interface Turn {
  role: "user" | "assistant";
  text: string;
}

interface ProjectDigest {
  project: string;
  turns: Turn[];
  files: Set<string>;
}

const USER_CAP = 1500;
const ASSISTANT_CAP = 1200;
const MIN_TURN_CHARS = 200;

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

function cleanUserText(text: string): string {
  return text
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "")
    .replace(/<pasted_content[\s\S]*?<\/pasted_content[^>]*>/g, "[pasted content omitted]")
    .trim();
}

// Harness-generated user entries (slash command echoes, interrupts, hook output) carry no intent.
function isHarnessNoise(text: string): boolean {
  return text === "" || text.startsWith("<") || text.startsWith("[Request interrupted") || text.startsWith("Caveat:");
}

function truncate(text: string, cap: number): string {
  return text.length <= cap ? text : `${text.slice(0, cap)} […]`;
}

function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter(isRecord)
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => String(block.text))
    .join("\n");
}

function extractEditedFiles(content: unknown, cwd: string): string[] {
  if (!Array.isArray(content)) return [];
  const files: string[] = [];
  for (const block of content) {
    if (!isRecord(block) || block.type !== "tool_use") continue;
    if (block.name !== "Edit" && block.name !== "Write") continue;
    const input = block.input;
    if (!isRecord(input) || typeof input.file_path !== "string") continue;
    // Only project-relative paths: anything outside the project is not blog material.
    if (cwd !== "" && input.file_path.startsWith(`${cwd}/`)) files.push(input.file_path.slice(cwd.length + 1));
  }
  return files;
}

async function readSession(path: string, sinceMs: number, digest: ProjectDigest): Promise<void> {
  const lines = createInterface({ input: createReadStream(path, "utf8"), crlfDelay: Infinity });
  for await (const line of lines) {
    // Cheap pre-filter: session files are large and mostly tool traffic.
    if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry) || entry.isSidechain === true || entry.isMeta === true) continue;
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    if (typeof entry.timestamp !== "string" || Date.parse(entry.timestamp) <= sinceMs) continue;
    const message = entry.message;
    if (!isRecord(message)) continue;
    const cwd = typeof entry.cwd === "string" ? entry.cwd : "";

    if (entry.type === "user") {
      const text = cleanUserText(extractText(message.content));
      if (!isHarnessNoise(text)) digest.turns.push({ role: "user", text: truncate(text, USER_CAP) });
      continue;
    }
    for (const file of extractEditedFiles(message.content, cwd)) digest.files.add(file);
    const text = extractText(message.content).trim();
    if (text !== "") digest.turns.push({ role: "assistant", text: truncate(text, ASSISTANT_CAP) });
  }
}

function rawSize(digest: ProjectDigest): number {
  return digest.turns.reduce((sum, turn) => sum + turn.text.length, 0);
}

function render(digests: ProjectDigest[], budget: number, blockedTerms: string[]): string {
  const total = digests.reduce((sum, digest) => sum + rawSize(digest), 0);
  const scale = total > budget ? budget / total : 1;
  const parts: string[] = [];
  for (const digest of digests) {
    parts.push(`# Project: ${digest.project}`);
    if (digest.files.size > 0) {
      parts.push(`Files edited: ${[...digest.files].slice(0, 60).join(", ")}`);
    }
    // Each project gets a share of the budget proportional to its activity.
    // Newest turns win when the per-turn floor would overflow that share.
    let remaining = Math.floor(rawSize(digest) * scale);
    const kept: string[] = [];
    for (const turn of [...digest.turns].reverse()) {
      const cap = Math.max(MIN_TURN_CHARS, Math.floor(turn.text.length * scale));
      const text = truncate(turn.text, cap);
      if (text.length > remaining) break;
      remaining -= text.length;
      kept.push(`## ${turn.role === "user" ? "Me" : "Claude"}\n${text}`);
    }
    parts.push(...kept.reverse());
  }
  let text = redact(parts.join("\n\n"));
  for (const term of blockedTerms) {
    text = text.replace(new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[REDACTED:project]");
  }
  return text;
}

async function main(): Promise<number> {
  const out = arg("out");
  if (out === undefined) {
    console.error("Missing --out <file>");
    return 1;
  }
  const config = loadConfig();
  const sinceArg = arg("since");
  const sinceMs =
    sinceArg !== undefined && sinceArg !== ""
      ? Date.parse(sinceArg)
      : Date.now() - config.firstRunLookbackHours * 3_600_000;
  if (Number.isNaN(sinceMs)) {
    console.error(`Invalid --since value: ${sinceArg}`);
    return 1;
  }

  const sessionsRoot = join(homedir(), ".claude", "projects");
  const digests: ProjectDigest[] = [];
  for (const project of config.allowedProjects) {
    // Claude Code names session folders after the project path with non-alphanumerics dashed.
    const folder = join(expandHome(config.projectsRoot), project).replace(/[^A-Za-z0-9]/g, "-");
    const dir = join(sessionsRoot, folder);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      continue;
    }
    const digest: ProjectDigest = { project, turns: [], files: new Set() };
    for (const name of names.filter((n) => n.endsWith(".jsonl")).sort()) {
      const path = join(dir, name);
      if ((await stat(path)).mtimeMs <= sinceMs) continue;
      await readSession(path, sinceMs, digest);
    }
    if (digest.turns.length > 0) digests.push(digest);
  }

  const text = render(digests, config.maxDigestChars, config.blockedTerms);
  await writeFile(out, text, { mode: 0o600 });
  console.log(
    JSON.stringify({ since: new Date(sinceMs).toISOString(), projects: digests.map((d) => d.project), chars: text.length }),
  );
  return text.length >= config.minDigestChars ? 0 : 3;
}

process.exit(await main());
