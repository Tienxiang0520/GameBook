// src/assets.js — 內建素材 + IndexedDB 自訂素材
// 自訂圖片與音訊保存在 IndexedDB；啟動時會自動搬移舊版 localStorage 資料。

const LEGACY_UPLOAD_KEY = 'gamebook:uploaded'
const DB_NAME = 'gamebook-assets'
const DB_VERSION = 1
const STORE_NAME = 'uploaded-assets'
const EXT_RE = /\.(png|jpe?g|gif|webp|mp3|wav|ogg)$/i

let folderAssets = []
let uploadedAssets = []
let databasePromise = null

function openAssetDatabase() {
  if (databasePromise) return databasePromise
  databasePromise = new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error('這個瀏覽器不支援 IndexedDB'))
      return
    }
    const request = window.indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'name' })
      }
    }
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => db.close()
      resolve(db)
    }
    request.onerror = () => reject(request.error || new Error('無法開啟素材資料庫'))
    request.onblocked = () => reject(new Error('素材資料庫正被其他分頁使用'))
  })
  return databasePromise
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('素材資料庫操作失敗'))
  })
}

function transactionComplete(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error || new Error('素材資料庫交易失敗'))
    transaction.onabort = () => reject(transaction.error || new Error('素材資料庫交易已取消'))
  })
}

async function readIndexedAssets() {
  const db = await openAssetDatabase()
  const transaction = db.transaction(STORE_NAME, 'readonly')
  const completed = transactionComplete(transaction)
  const assets = await requestResult(transaction.objectStore(STORE_NAME).getAll())
  await completed
  return assets
}

async function migrateLegacyAssets() {
  let legacy = []
  try {
    legacy = JSON.parse(localStorage.getItem(LEGACY_UPLOAD_KEY) || '[]')
  } catch {
    legacy = []
  }
  if (!Array.isArray(legacy) || !legacy.length) return false
  const db = await openAssetDatabase()
  const transaction = db.transaction(STORE_NAME, 'readwrite')
  const store = transaction.objectStore(STORE_NAME)
  for (const asset of legacy) store.put(asset)
  await transactionComplete(transaction)
  localStorage.removeItem(LEGACY_UPLOAD_KEY)
  return true
}

async function initializeUploadedAssets() {
  try {
    await migrateLegacyAssets()
    uploadedAssets = await readIndexedAssets()
  } catch (error) {
    console.error('IndexedDB 素材載入失敗', error)
    try {
      uploadedAssets = JSON.parse(localStorage.getItem(LEGACY_UPLOAD_KEY) || '[]')
    } catch {
      uploadedAssets = []
    }
  }
}

export async function loadFolderAssets() {
  const folderRequest = fetch('./__assets.json')
    .then((response) => {
      if (!response.ok) throw new Error('no manifest')
      return response.json()
    })
    .catch(() => [])
  await initializeUploadedAssets()
  folderAssets = await folderRequest
  return getAssetList()
}

export function getUploadedAssets() {
  return [...uploadedAssets]
}

export function getAssetList() {
  return [...folderAssets, ...uploadedAssets]
}

export function findAsset(name, kind = null) {
  const key = String(name).replace(EXT_RE, '')
  return getAssetList().find(
    (asset) => (!kind || asset.kind === kind) &&
      (asset.name === name || asset.name.replace(EXT_RE, '') === key),
  ) || null
}

export function loadAssetImage(asset) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('載入失敗：' + asset.name))
    image.src = asset.url
  })
}

export async function addUploadedAsset(name, dataUrl, requestedCategory = null) {
  const kind = /\.(mp3|wav|ogg)$/i.test(name) ? 'audio' : 'image'
  const allowed = kind === 'audio' ? ['音效', '音樂'] : ['角色', '背景', 'UI 圖片']
  const category = allowed.includes(requestedCategory)
    ? requestedCategory
    : kind === 'audio' ? '音效' : '角色'
  const asset = { name, kind, category, url: dataUrl }
  try {
    const db = await openAssetDatabase()
    const transaction = db.transaction(STORE_NAME, 'readwrite')
    transaction.objectStore(STORE_NAME).put(asset)
    await transactionComplete(transaction)
    uploadedAssets = uploadedAssets.filter((item) => item.name !== name)
    uploadedAssets.push(asset)
    return true
  } catch (error) {
    console.error('IndexedDB 素材儲存失敗', error)
    return false
  }
}

export async function updateUploadedAssetCategory(name, category) {
  const current = uploadedAssets.find((item) => item.name === name)
  if (!current) return false
  const allowed = current.kind === 'audio' ? ['音效', '音樂'] : ['角色', '背景', 'UI 圖片']
  if (!allowed.includes(category)) return false
  const updated = { ...current, category }
  try {
    const db = await openAssetDatabase()
    const transaction = db.transaction(STORE_NAME, 'readwrite')
    transaction.objectStore(STORE_NAME).put(updated)
    await transactionComplete(transaction)
    uploadedAssets = uploadedAssets.map((item) => item.name === name ? updated : item)
    return true
  } catch (error) {
    console.error('IndexedDB 素材分類更新失敗', error)
    return false
  }
}

export function baseName(name) {
  return String(name).replace(EXT_RE, '')
}

export async function removeUploadedAsset(name) {
  try {
    const db = await openAssetDatabase()
    const transaction = db.transaction(STORE_NAME, 'readwrite')
    transaction.objectStore(STORE_NAME).delete(name)
    await transactionComplete(transaction)
    uploadedAssets = uploadedAssets.filter((item) => item.name !== name)
    return true
  } catch (error) {
    console.error('IndexedDB 素材刪除失敗', error)
    return false
  }
}

export function isUploadedAsset(name) {
  const key = String(name).replace(EXT_RE, '')
  return uploadedAssets.some(
    (asset) => asset.name === name || asset.name.replace(EXT_RE, '') === key,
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
