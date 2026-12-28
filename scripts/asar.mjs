import { readFileSync } from "node:fs";

/** Read an ASAR archive's header JSON and extract an integrity-covered entry by path. */
export function readAsarArchive(asarPath) {
  const buf = readFileSync(asarPath);
  const headerSize = buf.readUInt32LE(4);
  const jsonLen = buf.readUInt32LE(12);
  const header = JSON.parse(buf.subarray(16, 16 + jsonLen).toString("utf8"));
  const dataOffset = 8 + headerSize;
  const lookup = (relPath) => {
    let node = header;
    for (const part of relPath.split("/")) {
      if (!node?.files || !Object.hasOwn(node.files, part)) return null;
      node = node.files[part];
    }
    return node;
  };
  const readEntry = (relPath) => {
    const entry = lookup(relPath);
    if (!entry || entry.unpacked || entry.offset === undefined || entry.size === undefined) return null;
    const start = dataOffset + Number(entry.offset);
    return buf.subarray(start, start + entry.size);
  };
  return { lookup, readEntry };
}
