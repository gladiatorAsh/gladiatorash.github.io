#!/usr/bin/env node
// Saves Costco's public Member-Only Savings list as public/price-adjuster/deals.json.
// The Price Adjuster page matches it to purchases inside the visitor's browser, so no
// purchase data is ever in this repo. Runs in CI before `pnpm build`. No dependencies.
//
// If Costco refuses the request or the page changes, the existing file is left untouched
// and the page shows how old the list is.
//
// Usage: node scripts/fetch-costco-deals.mjs [saved-page.html]

import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SOURCE = "https://www.costco.com/o/-/warehouse-savings";
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../public/price-adjuster/deals.json");
const MIN_DEALS = 30; // fewer than this means the page layout changed

const isoDate = (s) => {
  const [m, d, y] = s.split("/").map(Number);
  return `${y < 100 ? 2000 + y : y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
};

export function parseDeals(html) {
  const valid = html.match(/Valid (\d{1,2}\/\d{1,2}\/\d{2,4}) ?[-–] ?(\d{1,2}\/\d{1,2}\/\d{2,4})/);
  if (!valid) throw new Error("no valid-date line found");
  // Offers sit in the page as JSON inside a script string, so quotes arrive as \"
  const data = html.replaceAll('\\"', '"');
  const items = {};
  for (const card of data.split('"cardDescription":"').slice(1)) {
    const field = (name) => card.match(new RegExp(`"${name}":"([^"]*)"`))?.[1] ?? "";
    const numbers = field("itemNumber").match(/\b\d{4,8}\b/g);
    const price = card.match(/"pricesOffCSObject":\[(.*?)\],"priceTable"/s)?.[1] ?? "";
    const text = (name) => price.match(new RegExp(`"${name}":"([^"]*)"`))?.[1] ?? "";
    const words = `${text("prepend_text")} ${text("append_text")}`;
    const values = [...(price.match(/"value":\[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([\d.,]+)"/g)].map((v) => Number(v[1].replace(/,/g, "")));
    const after = words.match(/after \$([\d.,]+) off/i);
    // "After $4 OFF" next to the sale price, or "Save $4" / "$4 OFF" as the amount itself
    const off = after ? Number(after[1].replace(/,/g, "")) : /save|off/i.test(words) || /"has_off":true/.test(price) ? (values.length === 1 ? values[0] : 0) : 0;
    if (!numbers || !(off > 0) || /%/.test(words)) continue;
    const where = field("applicability");
    const limit = Number(field("validDatesOverride").match(/limit (\d+)/i)?.[1]) || null;
    for (const n of numbers) items[n] = { off, limit, store: /warehouse/.test(where), online: /online/.test(where) };
  }
  return { source: SOURCE, start: isoDate(valid[1]), end: isoDate(valid[2]), items };
}

async function main() {
  const saved = process.argv[2];
  let html;
  if (saved) html = await readFile(saved, "utf8");
  else {
    const res = await fetch(SOURCE, { headers: { accept: "text/html" }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    html = await res.text();
  }
  const deals = parseDeals(html);
  const count = Object.keys(deals.items).length;
  if (count < MIN_DEALS) throw new Error(`only ${count} deals found`);
  await writeFile(OUT, JSON.stringify({ updated: new Date().toISOString(), ...deals }) + "\n");
  console.log(`Costco savings: ${count} item numbers, ${deals.start} to ${deals.end}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => console.log(`::warning::Costco savings list not refreshed (${err.message}); keeping the last one`));
}
