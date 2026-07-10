export function isFileTooLarge(sizeBytes: number, maxMb: number): boolean {
  return sizeBytes > maxMb * 1024 * 1024;
}

export function exceedsFileCount(fileCount: number, maxFiles: number): boolean {
  return fileCount > maxFiles;
}

export function hasEnoughDisk(freeBytes: number, minFreeGb: number): boolean {
  return freeBytes >= minFreeGb * 1024 * 1024 * 1024;
}
