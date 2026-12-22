import { build } from 'vite'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// A single classic script also works in WebViews without module subresource loading.
const root = fileURLToPath(new URL('./ui/', import.meta.url))
const outDir = resolve(process.argv[2])
const result = await build({
  root,
  configFile: false,
  base: './',
  logLevel: 'error',
  build: {
    outDir,
    write: false,
    emptyOutDir: false,
    target: 'chrome70',
    cssTarget: 'chrome70',
    modulePreload: false,
    cssCodeSplit: false,
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: join(root, 'main.tsx'),
      output: {
        format: 'iife',
        entryFileNames: 'reader.js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
})
const assets = result.output
const css = assets.filter((file) => file.fileName.endsWith('.css'))
const entry = assets.find((file) => file.fileName === 'reader.js')
if (css.length !== 1 || !entry?.code) throw Error('Reader bundle incomplete')
// WebView must render without fetching any subresources from the local origin.
// KaTeX ships three font encodings. Bundle one WOFF2 copy per family and weight.
const style = String(css[0].source).replace(/@font-face\{[^}]+\}/g, (rule) => {
  const match = rule.match(/url\(["']?\.\/([^"')]+\.woff2)["']?\)/)
  const font = match && assets.find((file) => file.fileName === 'assets/' + match[1])
  if (!font) throw Error('Missing reader font')
  const data = Buffer.from(font.source).toString('base64')
  return rule.replace(/src:[^;}]+/, 'src:url(data:font/woff2;base64,' + data + ') format("woff2")')
})
if (!style.includes('.layout') || !style.includes('.drawer') || /url\((?!data:)|<\/style/i.test(style))
  throw Error('Reader styles must be fully self-contained')
const script = entry.code.replace(/\r\n?/g, '\n').replace(/<\/script/gi, '<\\/script')
const digest = createHash('sha256').update(script).digest('base64')
const template = await readFile(join(root, 'index.html'), 'utf8')
const html = template
  .replace("script-src 'self'", "script-src 'sha256-" + digest + "'")
  .replace('</head>', () => '<style>' + style + '</style></head>')
  .replace('<script type="module" src="./main.tsx"></script>', () => '<script>' + script + '</script>')
if (!html.includes(style) || !html.includes(digest) || !html.includes(script))
  throw Error('Reader HTML build failed')
await mkdir(outDir, { recursive: true })
await writeFile(join(outDir, 'index.html'), html)
