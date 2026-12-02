// @vitest-environment node
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { createMemorySecretStore, createSecretStore } from "../src/main/connector-secrets";

const backend = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(`encrypted:${value}`),
  decryptString: (value: Buffer) => value.toString("utf8").replace(/^encrypted:/, ""),
};

describe("connector secret store", () => {
  it("stores and reads a secret by opaque reference", async () => {
    const store = createMemorySecretStore();

    const ref = await store.put("secret-token");

    expect(ref).toEqual(expect.stringMatching(/^secret-/));
    expect(await store.get(ref)).toBe("secret-token");
  });

  it("returns null for an unknown reference and removes stored secrets", async () => {
    const store = createMemorySecretStore();
    const ref = await store.put("secret-token");

    await store.remove(ref);

    expect(await store.get(ref)).toBeNull();
    expect(await store.get("secret-missing")).toBeNull();
  });

  it("stores, reads, and removes a value under a named reference", async () => {
    const store = createMemorySecretStore();

    await store.set("named-token", "secret-token");

    expect(await store.get("named-token")).toBe("secret-token");
    await store.remove("named-token");
    expect(await store.get("named-token")).toBeNull();
  });

  it("rejects an empty named reference", async () => {
    const store = createMemorySecretStore();

    await expect(store.set("", "secret-token")).rejects.toThrow(/ref/i);
  });

  it("encrypts named file secrets and applies restrictive permissions", async () => {
    const root = await mkdtemp(join(tmpdir(), "connector-secrets-"));
    const file = join(root, "nested", "secrets.json");
    try {
      const store = createSecretStore(file, backend);

      await expect(store.set(" ", "secret-token")).rejects.toThrow(/ref/i);
      await store.set("named-token", "secret-token");

      expect(await store.get("named-token")).toBe("secret-token");
      expect(await readFile(file, "utf8")).not.toContain("secret-token");
      expect((await stat(join(root, "nested"))).mode & 0o777).toBe(0o700);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
