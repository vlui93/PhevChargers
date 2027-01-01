// Stops a deploy when data/charger-prices.json has a mistake, so the last good site stays up.
import { readFile } from 'node:fs/promises';
import { readShared } from '../js/shared.js';

const file = process.argv[2] || 'data/charger-prices.json';
let out;
try { out = readShared(JSON.parse(await readFile(file, 'utf8'))); }
catch (e) { out = { entries: [], problems: [`not valid JSON (${e.message})`] }; }
for (const p of out.problems) console.log(`::error file=${file}::${p}`);
console.log(`${out.entries.length} shared charger prices, ${out.problems.length} problems`);
process.exit(out.problems.length ? 1 : 0);
