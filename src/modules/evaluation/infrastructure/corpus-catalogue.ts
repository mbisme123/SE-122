import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CorpusCatalogueReader } from "../ports/store.ts";

type CatalogueItem = {
  id: string;
  sha256: string | null;
  officialUrl: string;
  landingUrl: string;
};

export function createCorpusCatalogueReader(
  manifestPath = join(process.cwd(), "data", "corpus", "manifest.json"),
): CorpusCatalogueReader {
  let cached: Promise<CatalogueItem[]> | undefined;

  function load(): Promise<CatalogueItem[]> {
    if (!cached) {
      cached = readFile(manifestPath, "utf8")
        .then((raw) => {
          const parsed = JSON.parse(raw) as { items?: unknown };
          if (!Array.isArray(parsed.items)) return [];
          return parsed.items
            .filter(
              (item): item is CatalogueItem =>
                Boolean(item) &&
                typeof item === "object" &&
                typeof (item as CatalogueItem).id === "string",
            )
            .map((item) => ({
              id: item.id,
              sha256:
                typeof item.sha256 === "string"
                  ? item.sha256.toLowerCase()
                  : null,
              officialUrl:
                typeof item.officialUrl === "string" ? item.officialUrl : "",
              landingUrl:
                typeof item.landingUrl === "string" ? item.landingUrl : "",
            }));
        })
        .catch(() => []);
    }
    return cached;
  }

  return {
    async findBySource(sha256, sourceUrl) {
      const items = await load();
      const targetHash = sha256.toLowerCase();
      const byHash = items.find((item) => item.sha256 === targetHash);
      if (byHash) return byHash.id;
      const byUrl = items.find(
        (item) =>
          item.officialUrl === sourceUrl || item.landingUrl === sourceUrl,
      );
      return byUrl?.id ?? null;
    },
  };
}
