import { statfs } from "node:fs/promises";

type StatfsLike = (path: string) => Promise<{ bavail: number; bsize: number }>;

export async function getFreeDiskBytes(
  path: string,
  statfsFn: StatfsLike = statfs,
): Promise<number> {
  try {
    const stats = await statfsFn(path);
    return stats.bavail * stats.bsize;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}
