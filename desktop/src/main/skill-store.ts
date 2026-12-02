import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { strFromU8, unzipSync } from "fflate";

export type SkillSource = "skillhub" | "local";

export type InstalledSkill = {
  slug: string;
  name: string;
  description: string;
  version: string | null;
  source: SkillSource;
  enabled: boolean;
  installedAt: string;
};

export type SkillInstallMetadata = {
  name?: string;
  description?: string;
  version?: string;
};

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,99}$/;
const CONVERSATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_ENTRIES = 500;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_SKILL_BYTES = 2 * 1024 * 1024;
const MAX_SKILL_CHARS = 200_000;
const FRONTMATTER_FIELDS = ["name", "description", "slug", "displayName", "version"] as const;

type Frontmatter = Partial<Record<(typeof FRONTMATTER_FIELDS)[number], string>>;

function assertSlug(slug: string): void {
  if (!SLUG_PATTERN.test(slug)) throw new Error("非法技能标识");
}

function sanitizeSlug(value: string): string {
  const slug = value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || "custom-skill";
}

function isInstalledSkill(value: unknown): value is InstalledSkill {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.slug === "string"
    && SLUG_PATTERN.test(record.slug)
    && typeof record.name === "string"
    && typeof record.description === "string"
    && (record.version === null || typeof record.version === "string")
    && (record.source === "skillhub" || record.source === "local")
    && typeof record.enabled === "boolean"
    && typeof record.installedAt === "string";
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
    || (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return trimmed;
}

export function parseSkillFrontmatter(content: string): Frontmatter {
  if (!content.startsWith("---")) return {};
  const end = content.indexOf("\n---", 3);
  if (end === -1) return {};
  const lines = content.slice(3, end).split(/\r?\n/);
  const values: Record<string, string> = {};
  let section = "";
  for (const line of lines) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const match = /^(\s*)([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!match) continue;
    const indent = match[1].length;
    const key = match[2];
    const raw = match[3].trim();
    if (indent === 0) {
      section = raw ? "" : key;
      if (raw) values[key] = unquote(raw);
      continue;
    }
    if (section === "metadata" && raw) values[`metadata.${key}`] = unquote(raw);
  }
  return {
    ...(values.name ? { name: values.name } : {}),
    ...(values.description ? { description: values.description } : {}),
    ...(values["metadata.slug"] ? { slug: values["metadata.slug"] } : {}),
    ...(values["metadata.displayName"] ? { displayName: values["metadata.displayName"] } : {}),
    ...(values["metadata.version"] ? { version: values["metadata.version"] } : {}),
  };
}

function normalizeEntryPath(raw: string): string | null {
  if (raw.startsWith("__MACOSX/") || raw.endsWith("/")) return null;
  const name = raw.replace(/\\/g, "/");
  if (name.startsWith("/") || /^[a-zA-Z]:/.test(name)) throw new Error("技能包包含非法路径");
  const segments = name.split("/");
  if (segments.some((segment) => segment === ".." || segment === "")) {
    throw new Error("技能包包含非法路径");
  }
  if (segments[segments.length - 1] === ".DS_Store") return null;
  return segments.join("/");
}

function extractZip(bytes: Uint8Array): Map<string, Uint8Array> {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error("技能包不是有效的 zip 文件");
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch {
    throw new Error("技能包解压失败");
  }
  const entries = Object.entries(files);
  if (entries.length > MAX_ENTRIES) throw new Error("技能包文件数量过多");
  let total = 0;
  const result = new Map<string, Uint8Array>();
  for (const [raw, data] of entries) {
    const path = normalizeEntryPath(raw);
    if (path === null) continue;
    total += data.byteLength;
    if (total > MAX_TOTAL_BYTES) throw new Error("技能包体积过大");
    result.set(path, data);
  }
  return result;
}

function findSkillMarkdown(paths: Iterable<string>): string {
  const candidates = [...paths].filter((path) => path.endsWith("SKILL.md"));
  const root = candidates.find((path) => path === "SKILL.md");
  if (root) return root;
  if (candidates.length === 0) throw new Error("技能包缺少 SKILL.md");
  return candidates.sort((left, right) => left.split("/").length - right.split("/").length)[0];
}

export function readSkillMarkdownFromZip(bytes: Uint8Array): string {
  const entries = extractZip(bytes);
  const skillPath = findSkillMarkdown(entries.keys());
  const content = strFromU8(entries.get(skillPath) as Uint8Array);
  return content.length > MAX_SKILL_CHARS ? content.slice(0, MAX_SKILL_CHARS) : content;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export class SkillStore {
  constructor(private readonly root: string) {}

  private get metadataPath(): string {
    return join(this.root, "skills.json");
  }

  private async readMetadata(): Promise<InstalledSkill[]> {
    try {
      const parsed = JSON.parse(await readFile(this.metadataPath, "utf8")) as unknown;
      return Array.isArray(parsed) ? parsed.filter(isInstalledSkill) : [];
    } catch {
      return [];
    }
  }

  private async writeMetadata(skills: InstalledSkill[]): Promise<void> {
    await mkdir(dirname(this.metadataPath), { recursive: true, mode: 0o700 });
    await writeFile(this.metadataPath, JSON.stringify(skills, null, 2), { mode: 0o600 });
  }

  private record(
    slug: string,
    frontmatter: Frontmatter,
    metadata: SkillInstallMetadata,
    source: SkillSource,
  ): InstalledSkill {
    return {
      slug,
      name: frontmatter.displayName || frontmatter.name || metadata.name || slug,
      description: frontmatter.description || metadata.description || "",
      version: frontmatter.version || metadata.version || null,
      source,
      enabled: true,
      installedAt: new Date().toISOString(),
    };
  }

  async list(): Promise<InstalledSkill[]> {
    return this.readMetadata();
  }

  async get(slug: string): Promise<InstalledSkill | null> {
    assertSlug(slug);
    return (await this.readMetadata()).find((skill) => skill.slug === slug) ?? null;
  }

  async readContent(slug: string): Promise<string> {
    assertSlug(slug);
    const target = join(this.root, slug, "SKILL.md");
    const descriptor = await stat(target).catch(() => null);
    if (!descriptor?.isFile()) throw new Error("技能内容不存在");
    if (descriptor.size > MAX_SKILL_BYTES) throw new Error("技能文件过大");
    const realRoot = await realpath(this.root).catch(() => resolve(this.root));
    const realTarget = await realpath(target);
    if (!realTarget.startsWith(`${realRoot}${sep}`)) throw new Error("技能文件不可用");
    const content = await readFile(realTarget, "utf8");
    return content.length > MAX_SKILL_CHARS ? content.slice(0, MAX_SKILL_CHARS) : content;
  }

  async installZip(
    slug: string,
    bytes: Uint8Array,
    metadata: SkillInstallMetadata = {},
  ): Promise<InstalledSkill> {
    assertSlug(slug);
    if (await this.get(slug)) throw new Error("该技能已安装");
    return this.installEntries(slug, extractZip(bytes), metadata, "skillhub");
  }

  async importZip(bytes: Uint8Array): Promise<InstalledSkill> {
    const entries = extractZip(bytes);
    const skillPath = findSkillMarkdown(entries.keys());
    const content = strFromU8(entries.get(skillPath) as Uint8Array);
    const frontmatter = parseSkillFrontmatter(content);
    const base = sanitizeSlug(frontmatter.slug || frontmatter.name || frontmatter.displayName || "custom-skill");
    const slug = await this.uniqueSlug(base);
    return this.installEntries(slug, entries, { name: frontmatter.name }, "local");
  }

  private async installEntries(
    slug: string,
    entries: Map<string, Uint8Array>,
    metadata: SkillInstallMetadata,
    source: SkillSource,
  ): Promise<InstalledSkill> {
    const skillPath = findSkillMarkdown(entries.keys());
    const prefix = skillPath === "SKILL.md" ? "" : skillPath.slice(0, skillPath.length - "SKILL.md".length);
    const temp = join(this.root, `.tmp-${randomUUID()}`);
    await mkdir(temp, { recursive: true, mode: 0o700 });
    try {
      for (const [path, data] of entries) {
        if (!path.startsWith(prefix)) continue;
        const relative = path.slice(prefix.length);
        if (!relative) continue;
        const destination = join(temp, relative);
        await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
        await writeFile(destination, data, { mode: 0o600 });
      }
      if (!(await exists(join(temp, "SKILL.md")))) throw new Error("技能包缺少 SKILL.md");
      const frontmatter = parseSkillFrontmatter(await readFile(join(temp, "SKILL.md"), "utf8"));
      const record = this.record(slug, frontmatter, metadata, source);
      const target = join(this.root, slug);
      await rename(temp, target);
      try {
        await this.writeMetadata([...(await this.readMetadata()), record]);
      } catch (error) {
        await rm(target, { recursive: true, force: true });
        throw error;
      }
      return record;
    } catch (error) {
      await rm(temp, { recursive: true, force: true });
      throw error;
    }
  }

  async importDirectory(sourceDir: string, displayName?: string): Promise<InstalledSkill> {
    const source = await realpath(sourceDir);
    const content = await readFile(join(source, "SKILL.md"), "utf8").catch(() => {
      throw new Error("所选文件夹缺少 SKILL.md");
    });
    const frontmatter = parseSkillFrontmatter(content);
    const base = sanitizeSlug(frontmatter.slug || displayName || frontmatter.name || frontmatter.displayName || basename(source));
    const slug = await this.uniqueSlug(base);
    const temp = join(this.root, `.tmp-${randomUUID()}`);
    await mkdir(temp, { recursive: true, mode: 0o700 });
    try {
      await copyDirectory(source, temp, { files: 0, bytes: 0 });
      if (!(await exists(join(temp, "SKILL.md")))) throw new Error("所选文件夹缺少 SKILL.md");
      const record = this.record(slug, frontmatter, { name: displayName }, "local");
      const target = join(this.root, slug);
      await rename(temp, target);
      try {
        await this.writeMetadata([...(await this.readMetadata()), record]);
      } catch (error) {
        await rm(target, { recursive: true, force: true });
        throw error;
      }
      return record;
    } catch (error) {
      await rm(temp, { recursive: true, force: true });
      throw error;
    }
  }

  private async uniqueSlug(base: string): Promise<string> {
    const taken = new Set((await this.readMetadata()).map((skill) => skill.slug));
    if (!taken.has(base) && !(await exists(join(this.root, base)))) return base;
    for (let index = 2; index < 100; index += 1) {
      const candidate = `${base.slice(0, 94)}-${index}`;
      if (!taken.has(candidate) && !(await exists(join(this.root, candidate)))) return candidate;
    }
    throw new Error("无法为技能生成唯一标识");
  }

  async setEnabled(slug: string, enabled: boolean): Promise<InstalledSkill[]> {
    assertSlug(slug);
    const skills = await this.readMetadata();
    const index = skills.findIndex((skill) => skill.slug === slug);
    if (index === -1) throw new Error("技能不存在");
    skills[index] = { ...skills[index], enabled: Boolean(enabled) };
    await this.writeMetadata(skills);
    return skills;
  }

  async uninstall(slug: string): Promise<InstalledSkill[]> {
    assertSlug(slug);
    const skills = await this.readMetadata();
    if (!skills.some((skill) => skill.slug === slug)) throw new Error("技能不存在");
    await rm(join(this.root, slug), { recursive: true, force: true });
    const next = skills.filter((skill) => skill.slug !== slug);
    await this.writeMetadata(next);
    return next;
  }
}

async function copyDirectory(
  source: string,
  destination: string,
  budget: { files: number; bytes: number },
): Promise<void> {
  const entries = await readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".git" || entry.name === "node_modules" || entry.name === ".DS_Store") continue;
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await mkdir(to, { recursive: true, mode: 0o700 });
      await copyDirectory(from, to, budget);
      continue;
    }
    if (!entry.isFile()) continue;
    budget.files += 1;
    if (budget.files > MAX_ENTRIES) throw new Error("技能文件夹文件数量过多");
    const descriptor = await stat(from);
    budget.bytes += descriptor.size;
    if (budget.bytes > MAX_TOTAL_BYTES) throw new Error("技能文件夹体积过大");
    await copyFile(from, to);
  }
}

export class SkillSelectionStore {
  constructor(private readonly filePath: string) {}

  private async read(): Promise<Record<string, string[]>> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
      if (typeof parsed !== "object" || parsed === null) return {};
      const records: Record<string, string[]> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (!CONVERSATION_ID_PATTERN.test(key)) continue;
        const raw = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
        const slugs = Array.from(new Set(raw.filter((item): item is string => typeof item === "string" && item.length > 0)));
        if (slugs.length) records[key] = slugs;
      }
      return records;
    } catch {
      return {};
    }
  }

  private async write(records: Record<string, string[]>): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true, mode: 0o700 });
    await writeFile(this.filePath, JSON.stringify(records, null, 2), { mode: 0o600 });
  }

  async get(conversationId: string): Promise<string[]> {
    if (!CONVERSATION_ID_PATTERN.test(conversationId)) return [];
    return (await this.read())[conversationId] ?? [];
  }

  async set(conversationId: string, slugs: string[]): Promise<void> {
    if (!CONVERSATION_ID_PATTERN.test(conversationId)) throw new Error("会话 ID 无效");
    const unique = Array.from(new Set(slugs));
    unique.forEach(assertSlug);
    const records = await this.read();
    if (unique.length === 0) {
      delete records[conversationId];
    } else {
      records[conversationId] = unique;
    }
    await this.write(records);
  }

  async removeSkill(slug: string): Promise<void> {
    const records = await this.read();
    let changed = false;
    for (const [key, slugs] of Object.entries(records)) {
      if (!slugs.includes(slug)) continue;
      const next = slugs.filter((item) => item !== slug);
      if (next.length) records[key] = next;
      else delete records[key];
      changed = true;
    }
    if (changed) await this.write(records);
  }
}
