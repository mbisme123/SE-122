import "server-only";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

export type DocumentStorage = {
  write(bytes: Uint8Array): Promise<string>;
  read(key: string): Promise<Uint8Array>;
  remove(key: string): Promise<void>;
};

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function createFileDocumentStorage(root: string): DocumentStorage {
  if (!isAbsolute(root))
    throw new Error("DOCUMENT_STORAGE_ROOT must be absolute");
  const storageRoot = resolve(root);
  const publicRoot = resolve(process.cwd(), "public");
  const fromPublic = relative(publicRoot, storageRoot);
  if (
    fromPublic === "" ||
    (!fromPublic.startsWith(`..${sep}`) && fromPublic !== "..")
  )
    throw new Error("DOCUMENT_STORAGE_ROOT must be outside public");

  function objectPath(key: string): string {
    if (!UUID.test(key)) throw new Error("Invalid storage key");
    const target = resolve(storageRoot, `${key}.bin`);
    const fromRoot = relative(storageRoot, target);
    if (!fromRoot || fromRoot.startsWith("..") || isAbsolute(fromRoot))
      throw new Error("Invalid storage key");
    return target;
  }

  return {
    async write(bytes) {
      await mkdir(storageRoot, { recursive: true });
      for (let attempt = 0; attempt < 3; attempt++) {
        const key = randomUUID();
        try {
          await writeFile(objectPath(key), bytes, { flag: "wx", mode: 0o600 });
          return key;
        } catch (error) {
          if (!(
            error &&
            typeof error === "object" &&
            "code" in error &&
            error.code === "EEXIST"
          ))
            throw error;
        }
      }
      throw new Error("Unable to allocate private storage key");
    },
    async read(key) {
      return new Uint8Array(await readFile(objectPath(key)));
    },
    async remove(key) {
      try {
        await unlink(objectPath(key));
      } catch (error) {
        if (!(
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "ENOENT"
        ))
          throw error;
      }
    },
  };
}
