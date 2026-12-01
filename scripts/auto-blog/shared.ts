import { readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface AutoBlogConfig {
  projectsRoot: string;
  allowedProjects: string[];
  blockedTerms: string[];
  firstRunLookbackHours: number;
  minDigestChars: number;
  maxDigestChars: number;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isConfig(record: unknown): record is AutoBlogConfig {
  if (!isRecord(record)) return false;
  return (
    typeof record.projectsRoot === "string" &&
    isStringArray(record.allowedProjects) &&
    isStringArray(record.blockedTerms) &&
    typeof record.firstRunLookbackHours === "number" &&
    typeof record.minDigestChars === "number" &&
    typeof record.maxDigestChars === "number"
  );
}

export function loadConfig(): AutoBlogConfig {
  const path = join(dirname(fileURLToPath(import.meta.url)), "config.json");
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isConfig(parsed)) throw new Error(`Invalid auto-blog config: ${path}`);
  return parsed;
}

export function expandHome(path: string): string {
  return path.startsWith("~") ? join(homedir(), path.slice(1)) : path;
}

interface SecretPattern {
  name: string;
  re: RegExp;
}

// Values that are obviously placeholders in example code, not real secrets.
const PLACEHOLDER = String.raw`(?!["']?(?:<|\$|\{|\*|\.\.\.|your|xxx|example|changeme|redacted|\[))`;

export const SECRET_PATTERNS: SecretPattern[] = [
  { name: "private-key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { name: "api-key-sk", re: /\bsk-[A-Za-z0-9_-]{20,}/g },
  { name: "github-token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g },
  { name: "aws-access-key", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "slack-token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { name: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}/g },
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { name: "bearer-token", re: /\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/g },
  { name: "url-credentials", re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]+@/gi },
  {
    name: "secret-assignment",
    re: new RegExp(
      String.raw`\b[A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|DATABASE_URL|DSN)[A-Za-z0-9_]*\s*[=:]\s*${PLACEHOLDER}["']?[^\s"']{8,}`,
      "gi",
    ),
  },
  { name: "email", re: /\b[A-Za-z0-9._%+-]+@(?!example\.)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g },
];

export function redact(text: string): string {
  let out = text;
  for (const { name, re } of SECRET_PATTERNS) {
    out = out.replace(re, `[REDACTED:${name}]`);
  }
  const home = homedir();
  out = out.split(home).join("~");
  out = out.split(`/home/${userInfo().username}`).join("~");
  return out;
}
