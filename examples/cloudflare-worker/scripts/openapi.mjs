import { writeFile } from 'node:fs/promises';
import { runtime } from '../test/runtime.mjs';

const app = runtime(() => { throw new Error('Unexpected upstream request'); });
try {
  const response = await app.fetch('/openapi.json');
  const spec = await response.json();
  if (!response.ok || !spec.paths) throw new Error('OpenAPI export failed');
  await writeFile('dist/openapi.json', JSON.stringify(spec, null, 2) + '\n');
  console.log('dist/openapi.json (' + Object.keys(spec.paths).length + ' routes)');
} finally { await app.close(); }
