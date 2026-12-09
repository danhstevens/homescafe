/**
 * RentCast request meter for this server's cache database.
 *   bun scripts/quota.ts          show this period's count
 *   bun scripts/quota.ts set 120  set it (e.g. to match the RentCast dashboard)
 */
import { rentcastUsage, setRentcastUsed } from "../src/data/quota.ts";

const [cmd, n] = process.argv.slice(2);
if (cmd === "set") {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 0) throw new Error("usage: bun scripts/quota.ts set <count>");
  setRentcastUsed(v);
}
console.log(rentcastUsage());
