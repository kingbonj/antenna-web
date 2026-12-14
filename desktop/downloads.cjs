const {createHash, randomUUID} = require("node:crypto");
const {constants} = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");

const audioTypes = {
  mp3:"audio/mpeg", m4a:"audio/mp4", aac:"audio/aac", ogg:"audio/ogg", opus:"audio/ogg",
  flac:"audio/flac", wav:"audio/wav", webm:"audio/webm", mp4:"audio/mp4", bin:"application/octet-stream",
};
const limit = 120 * 1024 * 1024;

function downloadKey(id) {
  if (typeof id !== "string" || !id || id.length > 8192) throw new Error("Invalid episode ID");
  return createHash("sha256").update(id).digest("hex");
}

function createDownloadStore(folder) {
  async function checkedFolder(create = false) {
    if (create) await fs.mkdir(folder, {recursive:true});
    const info = await fs.lstat(folder);
    if (!info.isDirectory()) throw new Error("Antenna’s download folder must be a directory");
    return folder;
  }

  async function find(id) {
    const suffix = ` [${downloadKey(id)}].`;
    try {
      const entries = await fs.readdir(await checkedFolder(), {withFileTypes:true});
      return entries.flatMap((entry) => {
        const name = entry.name;
        const extension = path.extname(name).slice(1);
        return entry.isFile() && name.endsWith(suffix + extension) && Object.hasOwn(audioTypes, extension) ?
          [{name:path.join(folder, name), extension}] : [];
      });
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
  }

  return {
    openFolder:() => checkedFolder(true),
    has:async (id) => Boolean((await find(id)).length),
    async save({id, title, extension, bytes}) {
      if (!ArrayBuffer.isView(bytes) || !bytes.byteLength || bytes.byteLength > limit || !Object.hasOwn(audioTypes, extension)) {
        throw new Error("Invalid audio download");
      }
      const key = downloadKey(id);
      const name = Array.from(String(title || "Episode").replace(/[<>:"/\\|?*\x00-\x1f]/g, " ").trim()).slice(0, 40).join("") || "Episode";
      await checkedFolder(true);
      const old = await find(id);
      const destination = path.join(folder, `${name} [${key}].${extension}`);
      const temporary = path.join(folder, `.antenna-${randomUUID()}.partial`);
      try {
        await fs.writeFile(temporary, bytes, {flag:"wx", mode:0o600});
        await fs.rename(temporary, destination);
      } finally {
        await fs.rm(temporary, {force:true});
      }
      for (const file of old) if (file.name !== destination) await fs.rm(file.name, {force:true});
    },
    async read(id) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const files = await find(id);
        const file = (id.startsWith("chip:") && files.find(({extension}) => extension === "mp3")) || files[0];
        if (!file) return null;
        let handle;
        try { handle = await fs.open(file.name, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); }
        catch (error) {
          if (error.code === "ENOENT" && attempt === 0) continue;
          throw error;
        }
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw new Error("Invalid saved audio file");
          const bytes = Buffer.allocUnsafe(stat.size);
          let offset = 0;
          while (offset < bytes.length) {
            const {bytesRead} = await handle.read(bytes, offset, bytes.length - offset, offset);
            if (!bytesRead) throw new Error("Saved audio file changed while reading");
            offset += bytesRead;
          }
          return {bytes, type:audioTypes[file.extension]};
        } finally {
          await handle.close();
        }
      }
    },
    async remove(id) {
      for (const file of await find(id)) await fs.rm(file.name, {force:true});
    },
  };
}

module.exports = {createDownloadStore};
