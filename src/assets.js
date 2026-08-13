// src/assets.js — 素材庫（第 13-15 步）
// 素材來源：① assets/ 資料夾（開發者放，dev server 提供清單）
//           ② 使用者上傳（存 localStorage）
// 中文檔名：顯示用中文名，內部一律用 URL 或 dataURL 取圖。

const UPLOAD_KEY = 'gamebook:uploaded'
const EXT_RE = /\.(png|jpe?g|gif|webp|mp3|wav|ogg)$/i

let folderAssets = [] // [{ name, kind, url }]

export async function loadFolderAssets() {
  try {
    const res = await fetch('./__assets.json')
    if (!res.ok) throw new Error('no manifest')
    folderAssets = await res.json()
  } catch {
    folderAssets = []
  }
  return getAssetList()
}

export function getUploadedAssets() {
  try {
    return JSON.parse(localStorage.getItem(UPLOAD_KEY) || '[]')
  } catch {
    return []
  }
}

export function getAssetList() {
  return [...folderAssets, ...getUploadedAssets()]
}

// 用名字找素材（容許帶或不帶副檔名，可指定 kind: 'image' | 'audio'）
export function findAsset(name, kind = null) {
  const key = String(name).replace(EXT_RE, '')
  return getAssetList().find(
    (a) => (!kind || a.kind === kind) && (a.name === name || a.name.replace(EXT_RE, '') === key),
  ) || null
}

export function loadAssetImage(asset) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('載入失敗：' + asset.name))
    img.src = asset.url
  })
}

// 上傳素材 → dataURL 存 localStorage（v1 夠用；像素畫都是小圖）
// 上傳的圖片預設算「角色」（畫圖/上傳大多是角色）；音效算「音效」。
// 想要背景：直接把圖放進 assets/背景/ 資料夾（重整頁面就會出現）。
export function addUploadedAsset(name, dataUrl) {
  const kind = /\.(mp3|wav|ogg)$/i.test(name) ? 'audio' : 'image'
  const category = kind === 'audio' ? '音效' : '角色'
  const list = getUploadedAssets().filter((a) => a.name !== name)
  list.push({ name, kind, category, url: dataUrl })
  try {
    localStorage.setItem(UPLOAD_KEY, JSON.stringify(list))
    return true
  } catch {
    return false
  }
}

// 去掉副檔名（例：「狗.png」→「狗」），插入指令時用
export function baseName(name) {
  return String(name).replace(EXT_RE, '')
}

export function removeUploadedAsset(name) {
  const list = getUploadedAssets().filter((a) => a.name !== name)
  try {
    localStorage.setItem(UPLOAD_KEY, JSON.stringify(list))
  } catch {
    // ignore
  }
}

export function isUploadedAsset(name) {
  const key = String(name).replace(EXT_RE, '')
  return getUploadedAssets().some(
    (a) => a.name === name || a.name.replace(EXT_RE, '') === key,
  )
}

export function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result)
    reader.onerror = () => reject(new Error('讀取檔案失敗'))
    reader.readAsDataURL(file)
  })
}
