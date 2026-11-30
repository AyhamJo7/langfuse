import { Keyring } from "../keyring";
import { type EncryptionKeyStore, type StoredEncryptionKey } from "../keyStore";
import { createEnvKeyProvider } from "../providers/envKey";
import { scopeLabel } from "../providers/types";

const TEST_ENCRYPTION_KEY = "ab".repeat(32);

export type MemoryKeyStore = EncryptionKeyStore & {
  rows: Map<string, StoredEncryptionKey>;
  /** Makes the next `findActive` fail, like a Postgres outage. */
  failNext: boolean;
};

/** Mirrors the Postgres store: one row per scope and version, first insert wins. */
export function memoryKeyStore(): MemoryKeyStore {
  const rows = new Map<string, StoredEncryptionKey>();
  const store: MemoryKeyStore = {
    rows,
    failNext: false,
    async findActive(scope) {
      if (store.failNext) {
        store.failNext = false;
        throw new Error("connection refused");
      }
      const versions = [...rows.entries()]
        .filter(([key]) => key.startsWith(`${scopeLabel(scope)}/`))
        .map(([, row]) => row)
        .sort((a, b) => b.version - a.version);
      return versions[0] ?? null;
    },
    async findVersion(scope, version) {
      return rows.get(`${scopeLabel(scope)}/${version}`) ?? null;
    },
    async insertIfAbsent(scope, key) {
      const rowKey = `${scopeLabel(scope)}/${key.version}`;
      if (!rows.has(rowKey)) rows.set(rowKey, key);
    },
  };
  return store;
}

/** A fresh keyring, as on another pod, over a shared store. */
export function memoryKeyring(
  store: EncryptionKeyStore,
  encryptionKey = TEST_ENCRYPTION_KEY,
): Keyring {
  return new Keyring({
    store,
    providers: [createEnvKeyProvider(encryptionKey)],
  });
}
