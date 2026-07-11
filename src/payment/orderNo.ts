export function generateOrderNo(now: Date = new Date(), rand: () => number = Math.random): string {
  const pad = (n: number, len: number) => String(n).padStart(len, "0");
  const ts =
    now.getUTCFullYear().toString() +
    pad(now.getUTCMonth() + 1, 2) +
    pad(now.getUTCDate(), 2) +
    pad(now.getUTCHours(), 2) +
    pad(now.getUTCMinutes(), 2) +
    pad(now.getUTCSeconds(), 2);
  const random = pad(Math.floor(rand() * 1_000_000), 6);
  return `CX${ts}${random}`;
}
