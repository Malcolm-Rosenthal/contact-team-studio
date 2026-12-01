// src/reader-publish.ts
import { encryptMarkdown, generateReaderKey } from './reader-crypto';

export interface ReaderConfig {
  key: string;
  /** Explicit overrides keyed by "type/name" (e.g. "chapter/Ogden"). */
  overrides: Record<string, boolean>;
}

export interface PublishCreds {
  owner: string;
  dataRepo: string;
  studioRepo: string; // e.g. "contact-team-studio"
  token: string;
}

interface ParsedBlock {
  key: string; // "type/name"
  type: 'part' | 'chapter' | 'scene' | 'beat' | 'sub-beat';
  level: number;
  headerLine: string;
  bodyLines: string[];
  wordCount: number;
}

const LEVELS: Record<ParsedBlock['type'], number> = {
  part: 1,
  chapter: 2,
  scene: 3,
  beat: 4,
  'sub-beat': 5,
};

function countWords(lines: string[]): number {
  const text = lines.join(' ').trim();
  return text ? text.split(/\s+/).length : 0;
}

/** Splits manuscript.md into ordered blocks for filtering and cascading toggles. */
export function parseBlocks(md: string): ParsedBlock[] {
  const lines = md.split(/\r?\n/);
  const blocks: ParsedBlock[] = [];
  let current: ParsedBlock | null = null;

  for (const line of lines) {
    const m = line.trim().match(/^\[\[(part|chapter|scene|beat|sub-beat)\/(.+?)\]\]$/i);
    if (m) {
      if (current) {
        current.wordCount = countWords(current.bodyLines);
        blocks.push(current);
      }
      const type = m[1].toLowerCase() as ParsedBlock['type'];
      const name = m[2].trim();
      current = {
        key: `${type}/${name}`,
        type,
        level: LEVELS[type],
        headerLine: line,
        bodyLines: [],
        wordCount: 0,
      };
    } else if (current) {
      current.bodyLines.push(line);
    }
  }
  if (current) {
    current.wordCount = countWords(current.bodyLines);
    blocks.push(current);
  }
  return blocks;
}

/** Returns total words in a block plus all of its descendant blocks. */
function subtreeWords(blocks: ParsedBlock[], index: number): number {
  const baseLevel = blocks[index].level;
  let total = blocks[index].wordCount;
  for (let i = index + 1; i < blocks.length && blocks[i].level > baseLevel; i++) {
    total += blocks[i].wordCount;
  }
  return total;
}

/** True if the section should be checked in the Outline drawer. */
export function isSectionIncluded(
  blocks: ParsedBlock[],
  index: number,
  config: ReaderConfig
): boolean {
  const key = blocks[index].key;
  if (key in config.overrides) return config.overrides[key];
  return subtreeWords(blocks, index) > 0;
}

/** Toggles a section and cascades to all nested child sections. */
export function toggleSectionCascade(
  blocks: ParsedBlock[],
  index: number,
  checked: boolean,
  config: ReaderConfig
): ReaderConfig {
  const next: ReaderConfig = { ...config, overrides: { ...config.overrides } };
  const baseLevel = blocks[index].level;
  next.overrides[blocks[index].key] = checked;

  for (let i = index + 1; i < blocks.length && blocks[i].level > baseLevel; i++) {
    next.overrides[blocks[i].key] = checked;
  }
  return next;
}

/** Builds the filtered Markdown containing only included sections. */
export function buildFilteredMarkdown(md: string, config: ReaderConfig): string {
  const blocks = parseBlocks(md);
  const out: string[] = [];

  for (let i = 0; i < blocks.length; i++) {
    if (!isSectionIncluded(blocks, i, config)) continue;
    out.push(blocks[i].headerLine);
    if (blocks[i].bodyLines.length) {
      out.push(...blocks[i].bodyLines);
    }
  }
  return out.join('\n').trim() + '\n';
}

// --- GITHUB REST HELPERS ---

async function ghGetFile(owner: string, repo: string, path: string, token: string) {
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub GET ${path} failed (${res.status})`);
  const json = await res.json();
  const content = new TextDecoder().decode(
    Uint8Array.from(atob(json.content.replace(/\n/g, '')), (c) => c.charCodeAt(0))
  );
  return { content, sha: json.sha as string };
}

async function ghPutFile(
  owner: string,
  repo: string,
  path: string,
  content: string,
  message: string,
  token: string,
  sha?: string
) {
  const bytes = new TextEncoder().encode(content);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);

  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${path}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ message, content: btoa(binary), ...(sha ? { sha } : {}) }),
  });
  if (!res.ok) throw new Error(`GitHub PUT ${path} failed (${res.status})`);
}

export async function loadReaderConfig(creds: PublishCreds): Promise<ReaderConfig> {
  const file = await ghGetFile(creds.owner, creds.dataRepo, 'reader.json', creds.token);
  if (file) return JSON.parse(file.content) as ReaderConfig;
  return { key: await generateReaderKey(), overrides: {} };
}

export async function saveReaderConfig(creds: PublishCreds, config: ReaderConfig): Promise<void> {
  const existing = await ghGetFile(creds.owner, creds.dataRepo, 'reader.json', creds.token);
  await ghPutFile(
    creds.owner,
    creds.dataRepo,
    'reader.json',
    JSON.stringify(config, null, 2),
    'Update reader visibility config',
    creds.token,
    existing?.sha
  );
}

/** Encrypts the filtered draft and pushes public/draft.enc to contact-team-studio. */
export async function publishReaderDraft(
  md: string,
  config: ReaderConfig,
  creds: PublishCreds
): Promise<string> {
  const filtered = buildFilteredMarkdown(md, config);
  const encrypted = await encryptMarkdown(filtered, config.key);
  const payload = JSON.stringify(encrypted);

  const existing = await ghGetFile(creds.owner, creds.studioRepo, 'public/draft.enc', creds.token);
  await ghPutFile(
    creds.owner,
    creds.studioRepo,
    'public/draft.enc',
    payload,
    'Publish encrypted reader draft',
    creds.token,
    existing?.sha
  );

  await saveReaderConfig(creds, config);

  return `https://${creds.owner.toLowerCase()}.github.io/${creds.studioRepo}/read.html#${config.key}`;
}