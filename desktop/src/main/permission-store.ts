import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type PermissionMode = "default" | "full";

type StoredFile = { mode: PermissionMode };

function normalizeMode(value: unknown): PermissionMode {
  return value === "full" ? "full" : "default";
}

export class PermissionStore {
  constructor(private readonly filePath: string) {}

  async get(): Promise<PermissionMode> {
    try {
      const parsed = JSON.parse(await readFile(this.filePath, "utf8")) as Partial<StoredFile>;
      return normalizeMode(parsed?.mode);
    } catch {
      return "default";
    }
  }

  async set(mode: PermissionMode): Promise<PermissionMode> {
    const normalized = normalizeMode(mode);
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, JSON.stringify({ mode: normalized }, null, 2), { mode: 0o600 });
    return normalized;
  }
}
