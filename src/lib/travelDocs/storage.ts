import { mkdir, readFile, rm, writeFile } from "fs/promises";
import path from "path";
import { del, get, put } from "@vercel/blob";
import { isBlobConfigured } from "@/lib/documents/invoiceBlob";

/**
 * Where passport and visa copies are kept.
 *
 * - Production: Vercel Blob with `access: "private"` (the store the invoice
 *   PDFs already use). Files are never publicly reachable; staff read them
 *   only through the admin-only route, which logs every view.
 * - Tests and local work without Blob: a git-ignored folder on this machine
 *   (`TRAVEL_DOCS_STORAGE=local` forces it, so test files never reach the
 *   client's real store).
 *
 * Production without Blob refuses uploads rather than writing personal
 * documents somewhere temporary.
 */

const LOCAL_DIR = path.join(process.cwd(), ".data", "travel-docs");

type Driver = "blob" | "local";

export function travelDocStorageDriver(): Driver | null {
  const forced = process.env.TRAVEL_DOCS_STORAGE?.trim().toLowerCase();
  if (forced === "local") return "local";
  if (forced === "blob") return isBlobConfigured() ? "blob" : null;
  if (isBlobConfigured()) return "blob";
  return process.env.NODE_ENV === "production" ? null : "local";
}

export class TravelDocStorageUnavailable extends Error {
  constructor() {
    super("Document uploads are not available right now. Please try again later or contact us.");
    this.name = "TravelDocStorageUnavailable";
  }
}

function requireDriver(): Driver {
  const driver = travelDocStorageDriver();
  if (!driver) throw new TravelDocStorageUnavailable();
  return driver;
}

/** Keys are generated server-side (random); still, never let one escape the folder. */
function localPath(key: string) {
  if (!/^travel-docs\/[A-Za-z0-9/_-]+\.(jpg|png|webp|pdf)$/.test(key)) {
    throw new Error("Invalid document key");
  }
  return path.join(LOCAL_DIR, key.replace(/^travel-docs\//, ""));
}

async function streamToBuffer(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

export async function putTravelDoc(key: string, body: Buffer, contentType: string) {
  if (requireDriver() === "local") {
    const file = localPath(key);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body, { flag: "wx" });
    return;
  }
  await put(key, body, {
    access: "private",
    contentType,
    addRandomSuffix: false,
    allowOverwrite: false,
  });
}

export async function readTravelDoc(key: string): Promise<Buffer | null> {
  if (requireDriver() === "local") {
    try {
      return await readFile(localPath(key));
    } catch {
      return null;
    }
  }
  try {
    const result = await get(key, { access: "private" });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    return streamToBuffer(result.stream);
  } catch (error) {
    console.error("[travel-docs] read failed", error);
    return null;
  }
}

/** Best effort: a missing file is already the goal. */
export async function deleteTravelDocFile(key: string) {
  try {
    if (requireDriver() === "local") {
      await rm(localPath(key), { force: true });
      return;
    }
    await del(key);
  } catch (error) {
    console.error("[travel-docs] delete failed", key, error);
  }
}
