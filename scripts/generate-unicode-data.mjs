import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const version = '18.0.0';
const directory = process.argv[2];
assert.ok(directory, 'Usage: node scripts/generate-unicode-data.mjs <extracted UCD directory>');

async function readRecords(file) {
  const contents = await readFile(join(directory, file), 'utf8');
  assert.ok(contents.startsWith(`# ${basename(file, '.txt')}-${version}.txt`), `${file} must be from Unicode ${version}`);
  return contents.split(/\r?\n/).map((line) => line.split('#', 1)[0].trim()).filter(Boolean)
    .map((line) => line.split(';').map((field) => field.trim()));
}

const normalize = (label) => label.toLowerCase().replace(/[-_ ]/g, '');
const aliases = await readRecords('PropertyValueAliases.txt');
const categories = new Map(aliases.filter(([property]) => property === 'gc')
  .map(([, short, name]) => [short, name.replaceAll('_', ' ')]));
const blocks = new Map(aliases.filter(([property]) => property === 'blk')
  .map(([, short, name]) => [normalize(name), short.replaceAll('_', ' ')]));

async function starts(file, missing, label) {
  const ranges = (await readRecords(file)).map(([range, value]) => {
    const [start, end = start] = range.split('..').map((point) => Number(`0x${point}`));
    const name = label(value);
    assert.ok(name, `${file} has an unknown property value: ${value}`);
    return { start, end, name };
  }).sort((a, b) => a.start - b.start);
  const entries = [];
  const add = (start, name) => {
    if (entries.at(-1)?.[1] !== name) entries.push([start, name]);
  };
  let next = 0;
  for (const { start, end, name } of ranges) {
    assert.ok(start >= next && end >= start && end <= 0x10ffff, `${file} has invalid or overlapping ranges`);
    if (start > next) add(next, missing);
    add(start, name);
    next = end + 1;
  }
  if (next <= 0x10ffff) add(next, missing);
  return entries;
}

const data = {
  category: await starts('extracted/DerivedGeneralCategory.txt', 'Unassigned', (name) => categories.get(name)),
  block: await starts('Blocks.txt', 'NB', (name) => blocks.get(normalize(name))),
  script: await starts('Scripts.txt', 'Unknown', (name) => name),
};

const lines = [
  `// Generated from the Unicode ${version} Character Database by scripts/generate-unicode-data.mjs.`,
  '// See THIRD_PARTY_NOTICES.md.',
  'export const unicodeProperties: Record<string, readonly (readonly [number, string])[]> = {',
];
for (const [family, entries] of Object.entries(data)) {
  lines.push(`  ${family}: [`);
  for (let i = 0; i < entries.length; i += 4) {
    const values = entries.slice(i, i + 4).map(([start, name]) => `[${start}, ${JSON.stringify(name)}]`);
    lines.push(`    ${values.join(', ')},`);
  }
  lines.push('  ],');
}
lines.push('};', '');
await writeFile(new URL('../src/metrics/unicode-data.ts', import.meta.url), lines.join('\n'));
