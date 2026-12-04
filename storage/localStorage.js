// Keeps uploaded files in a folder on this machine. Fine for development.
// A host's disk is usually wiped on every deploy, which is why the brief
// moves to a cloud store for the real thing.
import fs from "node:fs";
import path from "node:path";

export function createLocalStorage(directory) {
  const root = path.resolve(directory);

  // Keys are made by the app, never by a user. This check is a second line
  // of defence: a key may not climb out of the uploads folder.
  function pathFor(key) {
    const full = path.resolve(root, key);
    if (!full.startsWith(root + path.sep)) throw new Error("storage key leaves the uploads folder");
    return full;
  }

  return {
    name: "local",
    async save(key, buffer) {
      const full = pathFor(key);
      await fs.promises.mkdir(path.dirname(full), { recursive: true });
      await fs.promises.writeFile(full, buffer, { flag: "wx" }); // never overwrite
      return { url: null };
    },
    async read(key) {
      const full = pathFor(key);
      await fs.promises.access(full);
      return fs.createReadStream(full);
    },
    async remove(key) {
      await fs.promises.rm(pathFor(key), { force: true });
    },
  };
}
