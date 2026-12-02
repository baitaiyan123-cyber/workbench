export type MarketSkill = {
  slug: string;
  name: string;
  description: string;
  downloads: number;
  category: string;
  version: string | null;
};

export type MarketSkillList = {
  skills: MarketSkill[];
  total: number;
};

export type SkillCategory = {
  key: string;
  name: string;
};

export type SkillMarketQuery = {
  keyword?: string;
  category?: string;
  page?: number;
  pageSize?: number;
  sortBy?: string;
};

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,99}$/;
const MAX_DOWNLOAD_BYTES = 40 * 1024 * 1024;

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toMarketSkill(raw: unknown): MarketSkill | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const slug = text(record.slug);
  if (!SLUG_PATTERN.test(slug)) return null;
  return {
    slug,
    name: text(record.name) || slug,
    description: text(record.description_zh) || text(record.description),
    downloads: numberValue(record.downloads),
    category: text(record.category),
    version: text(record.version) || null,
  };
}

function toCategory(raw: unknown): SkillCategory | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const key = text(record.key);
  const name = text(record.name);
  return key && name ? { key, name } : null;
}

export class SkillHubClient {
  constructor(
    private readonly baseUrl = "https://api.skillhub.cn",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private async requestJson(path: string, timeoutMs: number): Promise<any> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new Error("无法连接 SkillHub，请检查网络");
    }
    if (!response.ok) throw new Error(`SkillHub 请求失败：HTTP ${response.status}`);
    return response.json().catch(() => {
      throw new Error("SkillHub 返回格式错误");
    });
  }

  async listSkills(query: SkillMarketQuery = {}): Promise<MarketSkillList> {
    const params = new URLSearchParams({
      keyword: query.keyword?.trim() ?? "",
      category: query.category?.trim() ?? "",
      sortBy: query.sortBy?.trim() || "downloads",
      page: String(Math.max(1, Math.floor(query.page ?? 1))),
      pageSize: String(Math.min(50, Math.max(1, Math.floor(query.pageSize ?? 20)))),
    });
    const data = await this.requestJson(`/api/skills?${params.toString()}`, 15_000);
    const skills = Array.isArray(data?.data?.skills)
      ? data.data.skills.map(toMarketSkill).filter((skill: MarketSkill | null): skill is MarketSkill => skill !== null)
      : [];
    return {
      skills,
      total: Math.max(numberValue(data?.data?.total), skills.length),
    };
  }

  async listCategories(): Promise<SkillCategory[]> {
    const data = await this.requestJson("/api/v1/categories", 15_000);
    const items = Array.isArray(data?.items) ? data.items : [];
    return items
      .map(toCategory)
      .filter((item: SkillCategory | null): item is SkillCategory => item !== null);
  }

  async getSkill(slug: string): Promise<MarketSkill> {
    if (!SLUG_PATTERN.test(slug)) throw new Error("非法技能标识");
    const data = await this.requestJson(`/api/v1/skills/${encodeURIComponent(slug)}`, 15_000);
    const skill = data?.skill;
    const record = typeof skill === "object" && skill !== null ? skill as Record<string, unknown> : {};
    return {
      slug,
      name: text(record.displayName) || text(record.name) || slug,
      description: text(record.summary_zh) || text(record.summary) || text(record.description),
      downloads: numberValue((record.stats as Record<string, unknown> | undefined)?.downloads),
      category: text(record.category),
      version: text(data?.latestVersion?.version) || null,
    };
  }

  async downloadSkill(slug: string): Promise<Uint8Array> {
    if (!SLUG_PATTERN.test(slug)) throw new Error("非法技能标识");
    let response: Response;
    try {
      response = await this.fetchImpl(
        `${this.baseUrl}/api/v1/download?slug=${encodeURIComponent(slug)}`,
        { signal: AbortSignal.timeout(60_000) },
      );
    } catch {
      throw new Error("无法下载 SkillHub 技能，请检查网络");
    }
    if (!response.ok) throw new Error(`SkillHub 下载失败：HTTP ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error("技能包体积异常");
    }
    if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error("下载内容不是有效的技能包");
    return bytes;
  }
}
