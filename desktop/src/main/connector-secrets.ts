import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";

export type SecretStore = {
  put(value: string): Promise<string>;
  set(ref: string, value: string): Promise<void>;
  get(ref: string): Promise<string | null>;
  remove(ref: string): Promise<void>;
};

type SecretBackend = {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(value: Buffer): string;
};

function assertBackend(backend: SecretBackend): void {
  if (!backend.isEncryptionAvailable()) throw new Error("系统密钥链不可用，无法安全保存连接器凭证");
}

function assertRef(ref: string): void {
  if (ref.trim() === "") throw new Error("secret ref must not be empty");
}

export function createSecretStore(filePath: string, backend: SecretBackend): SecretStore {
  const readSecrets = async (): Promise<Record<string, string>> => {
    try {
      const parsed = JSON.parse(await readFile(filePath, "utf8")) as unknown;
      if (typeof parsed !== "object" || parsed === null) return {};
      const secrets = Object.create(null) as Record<string, string>;
      for (const [ref, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string") secrets[ref] = value;
      }
      return secrets;
    } catch {
      return {};
    }
  };

  const writeSecrets = async (secrets: Record<string, string>): Promise<void> => {
    const directory = dirname(filePath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    await writeFile(filePath, JSON.stringify(secrets, null, 2), { mode: 0o600 });
    await chmod(filePath, 0o600);
  };

  return {
    async put(value) {
      assertBackend(backend);
      const ref = `secret-${randomUUID()}`;
      const secrets = await readSecrets();
      secrets[ref] = backend.encryptString(value).toString("base64");
      await writeSecrets(secrets);
      return ref;
    },
    async set(ref, value) {
      assertRef(ref);
      assertBackend(backend);
      const secrets = await readSecrets();
      secrets[ref] = backend.encryptString(value).toString("base64");
      await writeSecrets(secrets);
    },
    async get(ref) {
      assertBackend(backend);
      const secrets = await readSecrets();
      const encrypted = Object.prototype.hasOwnProperty.call(secrets, ref) ? secrets[ref] : undefined;
      if (!encrypted) return null;
      try {
        return backend.decryptString(Buffer.from(encrypted, "base64"));
      } catch {
        return null;
      }
    },
    async remove(ref) {
      const secrets = await readSecrets();
      if (!Object.prototype.hasOwnProperty.call(secrets, ref)) return;
      delete secrets[ref];
      await writeSecrets(secrets);
    },
  };
}

export function createMemorySecretStore(): SecretStore {
  const values = new Map<string, string>();
  return {
    async put(value) {
      const ref = `secret-${randomUUID()}`;
      values.set(ref, value);
      return ref;
    },
    async set(ref, value) {
      assertRef(ref);
      values.set(ref, value);
    },
    async get(ref) {
      return values.get(ref) ?? null;
    },
    async remove(ref) {
      values.delete(ref);
    },
  };
}
