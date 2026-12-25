// Writes the offline copy of what `ModelsDevCatalog.resellers()` answers. Run it before a release.
import { writeFile } from 'node:fs/promises';
import { ModelsDevCatalog } from '../src/adapters/kit/model-catalog.ts';

const response = await fetch('https://models.dev/api.json', { signal: AbortSignal.timeout(60_000) });
if (!response.ok) throw new Error(`models.dev returned HTTP ${response.status}`);
const text = await response.text();
const providers = new Set(Object.keys(JSON.parse(text)));
const counts = await new ModelsDevCatalog({ fetcher: async () => new Response(text) }).resellers();
const makers = [...counts].filter(([id, count]) => count > 1 && providers.has(id)).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
if (makers.length === 0) throw new Error('no maker of models found');
await writeFile(new URL('../src/adapters/kit/model-makers.json', import.meta.url), `${JSON.stringify(Object.fromEntries(makers), null, 2)}\n`);
console.log(`${makers.length} makers: ${makers.slice(0, 8).map(([id]) => id).join(', ')} …`);
