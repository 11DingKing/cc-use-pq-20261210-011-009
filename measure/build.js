import { readFile, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { resolve, relative, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { rollup } from 'rollup';

async function output(folder, mode, template) {
  await mkdir(folder, { recursive: true });
  const build = await rollup({ input: 'handheld/main.js' });
  try {
    const result = await build.write({
      dir: folder, format: 'es', entryFileNames: 'static/start-[hash].js',
      chunkFileNames: 'static/[name]-[hash].js', inlineDynamicImports: mode === 'single',
    });
    const parts = result.output.filter(item => item.type === 'chunk');
    const entry = '/' + parts.find(row => row.isEntry).fileName;
    const manifest = {
      mode, entry,
      files: parts.map(piece => ({
        href: '/' + piece.fileName,
        source: Object.entries(piece.modules).filter(([,data]) => data.renderedLength)
          .map(([path]) => relative(process.cwd(), path)).sort(),
        bytes: Buffer.byteLength(piece.code),
        brotli: brotliCompressSync(piece.code).length,
        imports: piece.imports.map(file => '/' + file),
        dynamic: piece.dynamicImports.map(file => '/' + file),
      })),
    };
    await Promise.all([
      writeFile(join(folder, 'index.html'), template.replace('__BOOT__', entry)),
      writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n'),
      copyFile('handheld/ridge.css', join(folder, 'ridge.css')),
    ]);
    return manifest;
  } finally { await build.close(); }
}
export async function buildAll(path) {
  const template = await readFile('handheld/index.html', 'utf8');
  return {
    split: await output(join(path, 'split'), 'split', template),
    single: await output(join(path, 'single'), 'single', template),
  };
}
if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(await buildAll(resolve('dist')), null, 2));
}
