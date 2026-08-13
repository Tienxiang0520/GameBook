import { defineConfig } from 'vite'
import { readdirSync, existsSync, mkdirSync, copyFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// 素材清單外掛：dev server 與 build 時自動產生 __assets.json 並複製 assets/ 資料夾
// 遞迴掃描 assets/（子資料夾 = 分類：背景/、角色/、音效/、音樂/），回傳 { name, kind, category, url }。
// 資料夾名以 _ 開頭（如 _original 備份）會跳過，不進素材庫。
function assetsManifestPlugin() {
  const assetsDir = fileURLToPath(new URL('./assets', import.meta.url))
  const IMAGE_RE = /\.(png|jpe?g|gif|webp)$/i
  const AUDIO_RE = /\.(mp3|wav|ogg)$/i

  function walk(dir, prefix) {
    const out = []
    if (!existsSync(dir)) return out
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('_')) continue // 跳過 _original 這類備份資料夾
      if (entry.isDirectory()) {
        out.push(...walk(join(dir, entry.name), prefix + entry.name + '/'))
      } else if (IMAGE_RE.test(entry.name) || AUDIO_RE.test(entry.name)) {
        const rel = prefix + entry.name
        out.push({
          name: entry.name,
          kind: IMAGE_RE.test(entry.name) ? 'image' : 'audio',
          // 分類 = 子資料夾名；放在根目錄的圖片預設算「角色」
          category: prefix.replace(/\/$/, '') || '角色',
          url: './assets/' + rel.split('/').map(encodeURIComponent).join('/'),
        })
      }
    }
    return out
  }

  function copyDirRecursive(src, dest) {
    if (!existsSync(src)) return
    if (!existsSync(dest)) mkdirSync(dest, { recursive: true })
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      if (entry.name.startsWith('_')) continue
      const srcPath = join(src, entry.name)
      const destPath = join(dest, entry.name)
      if (entry.isDirectory()) {
        copyDirRecursive(srcPath, destPath)
      } else {
        copyFileSync(srcPath, destPath)
      }
    }
  }

  return {
    name: 'gamebook-assets-manifest',
    configureServer(server) {
      server.middlewares.use('/__assets.json', (req, res) => {
        try {
          const files = walk(assetsDir, '')
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify(files))
        } catch (e) {
          res.statusCode = 500
          res.end(JSON.stringify({ error: String(e) }))
        }
      })
    },
    writeBundle(options) {
      const outDir = options.dir || 'dist'
      const files = walk(assetsDir, '')
      writeFileSync(join(outDir, '__assets.json'), JSON.stringify(files, null, 2))
      copyDirRecursive(assetsDir, join(outDir, 'assets'))

      // 複製 pyodide 核心檔至 dist/pyodide/ 供生產環境載入
      const pyodideSrc = fileURLToPath(new URL('./node_modules/pyodide', import.meta.url))
      const distPyodide = join(outDir, 'pyodide')
      if (!existsSync(distPyodide)) mkdirSync(distPyodide, { recursive: true })
      const pyFiles = ['pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json', 'pyodide.mjs', 'pyodide.js']
      for (const f of pyFiles) {
        const srcFile = join(pyodideSrc, f)
        if (existsSync(srcFile)) {
          copyFileSync(srcFile, join(distPyodide, f))
        }
      }
    },
  }
}

export default defineConfig({
  base: './',
  server: {
    port: 5173,
  },
  // Pyodide 的 asm.mjs 很大且自己管理 wasm 載入，不能讓 Vite 預打包
  optimizeDeps: {
    exclude: ['pyodide'],
  },
  plugins: [assetsManifestPlugin()],
})
