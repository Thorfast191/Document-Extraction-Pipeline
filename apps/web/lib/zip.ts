import { crc32 } from "node:zlib";

export interface ZipEntry {
  name: string;
  data: Buffer;
}

/** The plain ZIP format stops at 4 GB and 65,535 files. Callers check before they start. */
export const ZIP_MAX_BYTES = 4_000_000_000;
export const ZIP_MAX_FILES = 60_000;

/**
 * Writes a ZIP file piece by piece, so a large account never has to fit in
 * memory. Files are stored without compression: PDFs and images hardly shrink.
 */
export async function* zip(entries: AsyncIterable<ZipEntry>): AsyncGenerator<Buffer> {
  const directory: Buffer[] = [];
  let offset = 0;
  for await (const { name, data } of entries) {
    const path = Buffer.from(name, "utf8");
    const about = Buffer.alloc(26);
    about.writeUInt16LE(20, 0); // needs ZIP 2.0
    about.writeUInt16LE(0x0800, 2); // names are UTF-8
    about.writeUInt16LE(0, 4); // stored, not compressed
    about.writeUInt16LE(0, 6); // time
    about.writeUInt16LE(0x21, 8); // date: 1 January 1980, the format's zero
    about.writeUInt32LE(crc32(data), 10);
    about.writeUInt32LE(data.length, 14);
    about.writeUInt32LE(data.length, 18);
    about.writeUInt16LE(path.length, 22);

    yield Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), about, path]);
    yield data;

    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.concat([Buffer.from("PK\x01\x02\x14\x00", "latin1"), about, tail, path]));
    offset += 30 + path.length + data.length;
  }
  const list = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(directory.length, 8);
  end.writeUInt16LE(directory.length, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(offset, 16);
  yield list;
  yield end;
}
