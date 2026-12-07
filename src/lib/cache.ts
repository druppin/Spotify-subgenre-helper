import { promises as fs } from "fs";
import path from "path";
import { profileDataDir } from "@/lib/settings";

/**
 * Swappable cache abstraction. File-backed by default (see FileCache) so
 * track context / AI summaries survive a dev-server restart; a database-
 * backed implementation can drop in later behind the same interface.
 */
export interface Cache<V = unknown> {
  get(key: string): Promise<V | undefined>;
  set(key: string, value: V, ttlMs?: number): Promise<void>;
  delete(key: string): Promise<void>;
  // Every unexpired entry, for building lookups across a whole namespace.
  entries(): Promise<[string, V][]>;
}

interface Entry<V> {
  value: V;
  expiresAt?: number;
}

export class InMemoryCache<V = unknown> implements Cache<V> {
  private store = new Map<string, Entry<V>>();

  async get(key: string): Promise<V | undefined> {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt && entry.expiresAt < Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  async set(key: string, value: V, ttlMs?: number): Promise<void> {
    this.store.set(key, {
      value,
      expiresAt: ttlMs ? Date.now() + ttlMs : undefined,
    });
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }

  async entries(): Promise<[string, V][]> {
    const now = Date.now();
    return [...this.store].filter(([, e]) => !e.expiresAt || e.expiresAt >= now).map(([k, e]) => [k, e.value]);
  }
}


/**
 * One JSON file per namespace under .cache/. Simple, human-inspectable,
 * fine for a single-user local tool. Writes within this process are
 * serialized; it's not meant to survive multiple processes writing.
 */
export class FileCache<V = unknown> implements Cache<V> {
  private dir: string;
  private filePath: string;
  private loaded: Map<string, Entry<V>> | null = null;
  // Overlapping writeFile calls to one path can interleave and corrupt it
  // (bulk genre generation runs several requests at once), so writes queue.
  private writeChain: Promise<void> = Promise.resolve();

  constructor(namespace: string, dir: string) {
    this.dir = dir;
    this.filePath = path.join(dir, `${namespace}.json`);
  }

  private async load(): Promise<Map<string, Entry<V>>> {
    if (this.loaded) return this.loaded;
    try {
      const raw = await fs.readFile(this.filePath, "utf-8");
      this.loaded = new Map(Object.entries(JSON.parse(raw) as Record<string, Entry<V>>));
    } catch {
      this.loaded = new Map();
    }
    return this.loaded;
  }

  private persist(map: Map<string, Entry<V>>): Promise<void> {
    const write = this.writeChain.then(async () => {
      await fs.mkdir(this.dir, { recursive: true });
      await fs.writeFile(this.filePath, JSON.stringify(Object.fromEntries(map), null, 2), "utf-8");
    });
    this.writeChain = write.catch(() => {});
    return write;
  }

  async get(key: string): Promise<V | undefined> {
    const map = await this.load();
    const entry = map.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt && entry.expiresAt < Date.now()) {
      map.delete(key);
      await this.persist(map);
      return undefined;
    }
    return entry.value;
  }

  async set(key: string, value: V, ttlMs?: number): Promise<void> {
    const map = await this.load();
    map.set(key, { value, expiresAt: ttlMs ? Date.now() + ttlMs : undefined });
    await this.persist(map);
  }

  async delete(key: string): Promise<void> {
    const map = await this.load();
    map.delete(key);
    await this.persist(map);
  }

  async entries(): Promise<[string, V][]> {
    const map = await this.load();
    const now = Date.now();
    return [...map].filter(([, e]) => !e.expiresAt || e.expiresAt >= now).map(([k, e]) => [k, e.value]);
  }
}

// One process-wide cache instance per cache "namespace" (track context, summaries, ...).
// Kept in a module-level map so Next.js route handlers sharing the same server process
// reuse the same cache instead of creating a new one per request.
// On globalThis, like the database, so every route forgets the same copies.
const cacheHolder = globalThis as typeof globalThis & { __sghCaches?: Map<string, Cache<unknown>> };
const namespacedCaches = (cacheHolder.__sghCaches ??= new Map<string, Cache<unknown>>());

/** Drops every cache held in memory, so deleted files aren't served or written back. */
export function forgetCaches() {
  namespacedCaches.clear();
}

// The namespace's cache in the active profile's folder. Callers keep what
// getCache returns, so it looks the profile up again on every call.
function cacheFor(namespace: string): Cache<unknown> {
  const dir = profileDataDir();
  const key = `${dir}\0${namespace}`;
  let cache = namespacedCaches.get(key);
  if (!cache) {
    cache = new FileCache<unknown>(namespace, dir);
    namespacedCaches.set(key, cache);
  }
  return cache;
}

export function getCache<V = unknown>(namespace: string): Cache<V> {
  return {
    get: (key) => cacheFor(namespace).get(key) as Promise<V | undefined>,
    set: (key, value, ttlMs) => cacheFor(namespace).set(key, value, ttlMs),
    delete: (key) => cacheFor(namespace).delete(key),
    entries: () => cacheFor(namespace).entries() as Promise<[string, V][]>,
  };
}
