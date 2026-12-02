import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export type WorkspaceRecord = {
  workspaceId: string;
  displayName: string;
  root: string;
  rootFingerprint: string;
};

export type CredentialsRecord = {
  sessionToken: string;
};

export class WorkspaceStore {
  constructor(private readonly filePath: string) {}

  private get workspacesPath(): string {
    return join(dirname(this.filePath), "workspaces.json");
  }

  async get(): Promise<WorkspaceRecord | null> {
    try {
      return JSON.parse(await readFile(this.filePath, "utf8")) as WorkspaceRecord;
    } catch {
      return null;
    }
  }

  async set(record: WorkspaceRecord): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    await writeFile(this.filePath, JSON.stringify(record, null, 2), { mode: 0o600 });
    await this.saveWorkspace(record);
  }

  async saveWorkspace(record: WorkspaceRecord): Promise<void> {
    let records: Record<string, WorkspaceRecord> = {};
    try {
      records = JSON.parse(await readFile(this.workspacesPath, "utf8")) as Record<string, WorkspaceRecord>;
    } catch {
      records = {};
    }
    records[record.workspaceId] = record;
    await mkdir(dirname(this.workspacesPath), { recursive: true });
    await writeFile(this.workspacesPath, JSON.stringify(records, null, 2), { mode: 0o600 });
  }

  async getWorkspace(workspaceId: string): Promise<WorkspaceRecord | null> {
    try {
      const records = JSON.parse(await readFile(this.workspacesPath, "utf8")) as Record<string, WorkspaceRecord>;
      if (records[workspaceId]) return records[workspaceId];
      const legacy = await this.get();
      return legacy?.workspaceId === workspaceId ? legacy : null;
    } catch {
      const legacy = await this.get();
      return legacy?.workspaceId === workspaceId ? legacy : null;
    }
  }

  private get credentialsPath(): string {
    return join(dirname(this.filePath), "credentials.json");
  }

  async getCredentials(): Promise<CredentialsRecord | null> {
    try {
      return JSON.parse(await readFile(this.credentialsPath, "utf8")) as CredentialsRecord;
    } catch {
      return null;
    }
  }

  async setCredentials(record: CredentialsRecord): Promise<void> {
    await mkdir(dirname(this.credentialsPath), { recursive: true });
    await writeFile(this.credentialsPath, JSON.stringify(record, null, 2), { mode: 0o600 });
  }

  async clearCredentials(): Promise<void> {
    const { unlink } = await import("node:fs/promises");
    await unlink(this.credentialsPath).catch(() => undefined);
  }
}

