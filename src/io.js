// src/io.js — 匯出/匯入（第 19 步）
// 匯出：main.py（UTF-8 無 BOM）+ assets/（上傳的素材）→ zip
// 匯入：解壓 zip，還原程式碼與素材（容忍 BOM）

import JSZip from 'jszip'
import { getUploadedAssets, addUploadedAsset } from './assets.js'

export async function exportGame(code) {
  const zip = new JSZip()
  // JSZip 寫文字檔預設就是 UTF-8 無 BOM
  zip.file('main.py', code)
  for (const a of getUploadedAssets()) {
    const base64 = a.url.split(',')[1] || ''
    zip.file('assets/' + a.name, base64, { base64: true })
  }
  const blob = await zip.generateAsync({ type: 'blob' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = '我的遊戲.zip'
  link.click()
  URL.revokeObjectURL(url)
  return blob
}

export async function importGame(file) {
  const zip = await JSZip.loadAsync(file)
  let code = ''
  const main = zip.file('main.py')
  if (main) {
    code = await main.async('string')
    code = code.replace(/^\uFEFF/, '') // 去掉 BOM（utf-8-sig 容錯）
  }
  const importedAssets = []
  for (const path of Object.keys(zip.files)) {
    if (/^assets\/.+(\.png|jpe?g|gif|webp|mp3|wav|ogg)$/i.test(path)) {
      const f = zip.files[path]
      const base64 = await f.async('base64')
      const name = path.split('/').pop()
      const mime = /\.png$/i.test(name) ? 'image/png'
        : /\.jpe?g$/i.test(name) ? 'image/jpeg'
        : /\.gif$/i.test(name) ? 'image/gif'
        : /\.webp$/i.test(name) ? 'image/webp'
        : /\.mp3$/i.test(name) ? 'audio/mpeg'
        : /\.wav$/i.test(name) ? 'audio/wav'
        : 'audio/ogg'
      if (await addUploadedAsset(name, 'data:' + mime + ';base64,' + base64)) {
        importedAssets.push(name)
      }
    }
  }
  return { code, assets: importedAssets }
}
