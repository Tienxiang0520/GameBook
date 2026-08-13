import { EditorView, basicSetup } from 'codemirror'
import { python } from '@codemirror/lang-python'
import { indentUnit } from '@codemirror/language'
import { keymap } from '@codemirror/view'
import { indentWithTab } from '@codemirror/commands'
import { loadPyodide } from 'pyodide'
import { GameWorld } from './game.js'
import { createGameApi, PYTHON_BOOTSTRAP } from './api.js'
import { getSettings, setSetting } from './settings.js'
import { exportGame, importGame } from './io.js'
import {
  loadFolderAssets,
  getAssetList,
  addUploadedAsset,
  removeUploadedAsset,
  isUploadedAsset,
  fileToDataUrl,
  baseName,
} from './assets.js'
import { openPixelEditor } from './pixeleditor.js'
import './style.css'

// ── 初始範例程式（孩子打開就看到的第一支程式）──────────
const SAMPLE_CODE = `背景("草原")
貓 = 角色("貓咪", 100, 100)

def 更新():
    if 按著("→"):
        貓.往右(10)
`

// ── 程式碼編輯器 ───────────────────────────
const SAVE_KEY = 'gamebook:editor'
let saveTimer = null

function saveEditorNow() {
  try {
    localStorage.setItem(SAVE_KEY, editor.state.doc.toString())
  } catch {
    // 空間滿了就算了
  }
}

function scheduleAutosave() {
  if (!getSettings().autosave) return
  clearTimeout(saveTimer)
  saveTimer = setTimeout(saveEditorNow, 800)
}

const editor = new EditorView({
  parent: document.querySelector('#editor'),
  extensions: [
    basicSetup,
    python(),
    keymap.of([indentWithTab]),   // Tab = 縮排
    indentUnit.of('    '),        // Python 慣用 4 空格縮排
    EditorView.lineWrapping,
    EditorView.updateListener.of((update) => {
      if (update.docChanged) scheduleAutosave()
    }),
  ],
  doc: SAMPLE_CODE,
})

// 還原上次的編輯內容（第 18 步：自動存檔）
const savedCode = localStorage.getItem(SAVE_KEY)
if (savedCode) {
  editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: savedCode } })
}

// ── 按鍵偵測（第 9 步）────────────────────
const pressedKeys = new Set()

function editorFocused() {
  return editor.contentDOM === document.activeElement
}

window.addEventListener('keydown', (e) => {
  // 編輯器聚焦時：按鍵交給打字（空白、Tab、方向鍵都是正常編輯）
  // 編輯器沒聚焦（遊戲執行中）：攔截空白/方向鍵並追蹤，給 按著() 用
  if (editorFocused()) return
  if (e.key === ' ' || e.key.startsWith('Arrow')) e.preventDefault()
  pressedKeys.add(e.key)
  if (e.key.length === 1) {
    pressedKeys.add(e.key.toLowerCase())
    pressedKeys.add(e.key.toUpperCase())
  }
})

window.addEventListener('keyup', (e) => {
  if (!editorFocused()) {
    pressedKeys.delete(e.key)
    if (e.key.length === 1) {
      pressedKeys.delete(e.key.toLowerCase())
      pressedKeys.delete(e.key.toUpperCase())
    }
  }
})

// 視窗失焦時清掉所有按鍵，避免「卡鍵」
window.addEventListener('blur', () => {
  pressedKeys.clear()
})

// ── 遊戲畫面（第 6 步：世界 + 渲染）──────────
const canvas = document.querySelector('#game-canvas')
const world = new GameWorld(canvas)
world.render()
const gameApi = createGameApi(world, pressedKeys)

// Debug 視窗：你在瀏覽器按 F12 就能測試（例：window.__gamebook.world.addSprite('貓', null, 100, 100); window.__gamebook.world.render()）
window.__gamebook = { world, editor, gameApi, exportGame, importGame, getAssetList }

// ── 工具列按鈕（Pyodide 尚未接上，先做佔位）──────
const btnRun = document.querySelector('#btn-run')
const btnPause = document.querySelector('#btn-pause')
const messageBar = document.querySelector('#message-bar')
const loadingOverlay = document.querySelector('#loading-overlay')

function showMessage(text) {
  messageBar.textContent = text
  messageBar.classList.add('show')
}

// ── Pyodide（第 3 步：載入 + loading 畫面）────────
let pyodide = null

async function initPyodide() {
  loadingOverlay.hidden = false
  try {
    const isDev = import.meta.env.DEV
    pyodide = await loadPyodide({
      indexURL: isDev ? undefined : './pyodide/',
    })
    console.log('✅ Pyodide ready, version', pyodide.version)
  } catch (err) {
    console.error('Pyodide 載入失敗', err)
    showMessage('⚠️ 遊戲世界載入失敗：' + err.message)
  } finally {
    loadingOverlay.hidden = true
  }
}
initPyodide()

btnRun.addEventListener('click', async () => {
  // 執行中：這顆按鈕變成「⏹ 停止」，按了就把遊戲停掉
  if (gameActive) {
    stopGame()
    showMessage('⏹ 已停止，可以改程式再按 ▶ 執行')
    return
  }
  if (!pyodide) {
    showMessage('⚠️ 遊戲世界還在準備中，等一下再按 ▶')
    return
  }
  const code = normalizeFullWidth(editor.state.doc.toString())
  try {
    clearGlobals()
    world.clear()   // 每次執行從乾淨的世界開始
    gameApi.stop_music()   // 舊的音樂不帶進新的一局
    pyodide.globals.set('__gb', gameApi)   // 讓 Python 端可以呼叫 JS
    await pyodide.runPythonAsync(PYTHON_BOOTSTRAP)   // 註冊中文指令
    await pyodide.runPythonAsync(code)
    editor.contentDOM.blur()   // 鍵盤交給遊戲，不在編輯器裡移動游標
    btnRun.blur()
    startLoop()   // 第 10 步：開始遊戲迴圈（def 更新() 會一直跑）
    gameActive = true
    btnRun.textContent = '⏹ 停止'
    btnRun.title = '停止遊戲'
    btnRun.classList.add('running')
    showMessage('✅ 執行完畢')
  } catch (err) {
    showMessage('⚠️ ' + translateError(err))
  }
})

// 停止遊戲：回到「還沒執行」的狀態（執行/停止 兩態切換）
function stopGame() {
  stopLoop()          // 停止遊戲迴圈（也會還原暫停按鈕）
  gameApi.stop_music()   // 遊戲停了，音樂也停
  gameActive = false
  btnRun.textContent = '▶ 執行'
  btnRun.title = '執行'
  btnRun.classList.remove('running')
}

// 每次執行前清掉上次的變數，避免殘留（保留 builtins）
function clearGlobals() {
  pyodide.runPython(`
import builtins
for _name in list(globals()):
    if _name != "__builtins__":
        del globals()[_name]
`)
}

// ── 第 5 步：全形→半形正規化 ─────────────────
// 小孩用中文輸入法會打出（），，：；！？等全形符號，這些不是 Python 語法。
// 進入 Pyodide 前轉成半形；字串內的文字保留不動（畫面才好看）。
const FULLWIDTH_MAP = {
  '（': '(', '）': ')', '，': ',', '：': ':', '；': ';',
  '！': '!', '？': '?', '　': ' ', '～': '~',
  '［': '[', '］': ']', '｛': '{', '｝': '}',
  '“': '"', '”': '"', '‘': "'", '’': "'",
  '＝': '=', '＋': '+', '－': '-', '＊': '*', '／': '/',
  '＜': '<', '＞': '>',
}

function normalizeFullWidth(code) {
  let out = ''
  let inStr = null // null | '"' | "'" | '"""' | "'''"
  let i = 0
  while (i < code.length) {
    const ch = code[i]
    if (inStr === '"""' || inStr === "'''") {
      if (code.startsWith(inStr, i)) { out += inStr; i += 3; inStr = null; continue }
      out += ch; i++
      continue
    }
    if (inStr === '"' || inStr === "'") {
      if (ch === '\\') { out += ch + (code[i + 1] ?? ''); i += 2; continue }
      if (ch === inStr) { out += ch; i++; inStr = null; continue }
      out += ch; i++
      continue
    }
    // 不在字串內
    if (ch === '"' || ch === "'") {
      if (code.startsWith(ch.repeat(3), i)) { out += ch.repeat(3); i += 3; inStr = ch.repeat(3); continue }
      inStr = ch; out += ch; i++
      continue
    }
    out += FULLWIDTH_MAP[ch] ?? ch
    i++
  }
  return out
}

// ── 第 12 步：錯誤訊息翻譯（中文、講人話、附修法）──
function translateError(err) {
  const msg = String((err && err.message) || err || '')
  let m = msg.match(/NameError: name '([^']+)' is not defined/)
  if (m) return `找不到「${m[1]}」！檢查拼字，或先建立它（例：${m[1]} = 角色("名字")）`
  m = msg.match(/unmatched '\)'/)
  if (m) return '括號沒配對！每個 ( 都要有一個對應的 )'
  if (/was never closed|unexpected EOF|unmatched '\('/.test(msg)) return '括號沒關起來！每個 ( 都要有一個對應的 )'
  if (/IndentationError/.test(msg)) return '縮排怪怪的！if 和 def 下面的程式要往前空 4 格'
  m = msg.match(/AttributeError: '([^']+)' object has no attribute '([^']+)'/)
  if (m) return `「${m[1]}」沒有「${m[2]}」這個功能！可用：往右、往左、往上、往下、跳、隱藏、出現、刪除、移除、位置、碰到`
  m = msg.match(/TypeError: '([^']+)' object is not callable/)
  if (m) return `「${m[1]}」不是可以呼叫的函式，檢查是不是少打了括號`
  if (/SyntaxError/.test(msg)) return '寫法有點不對。檢查：是不是打到全形符號（（），，）？還是少了冒號（:）？'
  return '出錯了：' + msg.split('\n').pop()
}

// ── 第 10 步：遊戲迴圈（def 更新() 每秒跑 fps 次）──
let loopRunning = false
let loopRafId = 0
let lastTick = 0
let updating = false
let gameActive = false   // 遊戲是否執行中（執行按鈕的兩態切換）

function fpsInterval() {
  const fps = getSettings().fps || 60
  return Math.max(1, 1000 / fps)
}

function startLoop() {
  stopLoop()
  loopRunning = true
  lastTick = performance.now()
  btnPause.disabled = false
  btnPause.textContent = '⏸ 暫停'
  const tick = async (now) => {
    if (!loopRunning) return
    const interval = fpsInterval()
    if (now - lastTick >= interval && !updating) {
      lastTick = now - (now - lastTick) % interval
      updating = true
      try {
        // 呼叫 Python 的 更新()（沒定義就略過）
        const hasUpdate = pyodide.runPython(`'更新' in globals()`)
        if (hasUpdate) {
          await pyodide.runPythonAsync('更新()')
        }
        world.render()
      } catch (err) {
        showMessage('⚠️ 更新() 出錯了：' + translateError(err))
        stopGame()
      } finally {
        updating = false
      }
    }
    if (loopRunning) loopRafId = requestAnimationFrame(tick)
  }
  loopRafId = requestAnimationFrame(tick)
}

function stopLoop() {
  loopRunning = false
  cancelAnimationFrame(loopRafId)
  btnPause.disabled = true
  btnPause.textContent = '⏸ 暫停'
}

btnPause.addEventListener('click', () => {
  if (loopRunning) {
    loopRunning = false
    btnPause.textContent = '▶ 繼續'
  } else {
    btnPause.textContent = '⏸ 暫停'
    startLoop()
  }
})

// ── 素材庫面板（第 13-15 步 + 分類版）────────
const assetPanel = document.querySelector('#asset-panel')
const assetListEl = document.querySelector('#asset-list')
const btnAssets = document.querySelector('#btn-assets')
const btnUpload = document.querySelector('#btn-upload')
const fileUpload = document.querySelector('#file-upload')

btnAssets.addEventListener('click', () => {
  assetPanel.hidden = !assetPanel.hidden
  if (!assetPanel.hidden) renderAssetList()
})

// 素材右鍵選單
const assetContextMenu = document.createElement('div')
assetContextMenu.className = 'asset-context-menu'
assetContextMenu.hidden = true
document.body.appendChild(assetContextMenu)

document.addEventListener('click', () => {
  assetContextMenu.hidden = true
})

// 分組：背景 / 角色 / 音效 / 音樂。點擊插入的指令依分類不同：
//   背景 → 背景("草原")，角色 → 角色("狗")，音效 → 音效("點擊")，音樂 → 音樂("遊樂園")
function renderAssetList() {
  const list = getAssetList()
  assetListEl.innerHTML = ''
  if (list.length === 0) {
    assetListEl.innerHTML = '<div style="grid-column:1/-1;color:#888;font-size:13px">素材庫是空的～<br>把圖片放進 assets/背景/ 或 assets/角色/，或按 📁 上傳</div>'
    return
  }
  const groups = [
    { key: '背景', title: '🖼️ 背景', command: (n) => `背景("${n}")`, match: (a) => a.kind !== 'audio' && (a.category || '角色') === '背景' },
    { key: '角色', title: '🐱 角色', command: (n) => `角色("${n}")`, match: (a) => a.kind !== 'audio' && (a.category || '角色') === '角色' },
    { key: '音效', title: '🎵 音效', command: (n) => `音效("${n}")`, match: (a) => a.kind === 'audio' && (a.category || '音效') === '音效' },
    { key: '音樂', title: '🎼 音樂', command: (n) => `音樂("${n}")`, match: (a) => a.kind === 'audio' && a.category === '音樂' },
  ]
  for (const g of groups) {
    const items = list.filter(g.match)
    if (items.length === 0) continue
    const title = document.createElement('div')
    title.className = 'asset-group-title'
    title.textContent = g.title
    assetListEl.appendChild(title)
    for (const asset of items) {
      const card = document.createElement('div')
      card.className = 'asset-card'
      if (asset.kind === 'audio') {
        card.innerHTML = `<span class="asset-emoji">🎵</span><span class="asset-name">${escapeHtml(baseName(asset.name))}</span>`
      } else {
        card.innerHTML = `<img src="${asset.url}" alt=""><span class="asset-name">${escapeHtml(baseName(asset.name))}</span>`
      }
      // 點擊：插入對應的指令到編輯器游標處（去掉副檔名）
      card.title = `點左鍵：插入 ${g.command(baseName(asset.name))}\n點右鍵：素材選項`
      card.addEventListener('click', () => {
        insertAtCursor(g.command(baseName(asset.name)))
      })

      // 右鍵自訂選單（選項 A + 方案 1：僅自訂上傳/繪製素材可刪除）
      card.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        e.stopPropagation()
        const uploaded = isUploadedAsset(asset.name)
        const name = baseName(asset.name)

        assetContextMenu.innerHTML = ''
        const item = document.createElement('div')
        item.className = 'ctx-item' + (uploaded ? ' danger' : ' disabled')
        item.innerHTML = uploaded ? `🗑️ 刪除素材「${escapeHtml(name)}」` : `🔒 系統內建素材（不可刪除）`

        if (uploaded) {
          item.addEventListener('click', () => {
            assetContextMenu.hidden = true
            confirmDeleteAsset(asset.name)
          })
        }
        
        assetContextMenu.appendChild(item)

        assetContextMenu.style.left = Math.min(e.clientX, window.innerWidth - 180) + 'px'
        assetContextMenu.style.top = Math.min(e.clientY, window.innerHeight - 60) + 'px'
        assetContextMenu.hidden = false
      })

      assetListEl.appendChild(card)
    }
  }
}

// 刪除自訂素材確認彈窗（防誤觸機制）
function confirmDeleteAsset(fullName) {
  const name = baseName(fullName)
  const overlay = document.createElement('div')
  overlay.className = 'modal-overlay'
  overlay.innerHTML = `
    <div class="modal" style="max-width: 360px;">
      <h3>🗑️ 刪除素材確認</h3>
      <p style="margin: 14px 0; font-size: 15px; color: #333; line-height: 1.5;">確定要刪除自訂素材 <b>「${escapeHtml(name)}」</b> 嗎？<br><span style="font-size: 13px; color: #888;">刪除後無法復原喔！</span></p>
      <div style="display: flex; gap: 10px; justify-content: center; margin-top: 16px;">
        <button class="btn-confirm-delete" style="padding: 8px 16px; border: none; border-radius: 8px; background: #e53935; color: #fff; font-weight: bold; cursor: pointer;">確定刪除</button>
        <button class="btn-cancel-delete" style="padding: 8px 16px; border: none; border-radius: 8px; background: #e0e0e0; color: #333; cursor: pointer;">取消</button>
      </div>
    </div>
  `
  overlay.querySelector('.btn-confirm-delete').addEventListener('click', () => {
    removeUploadedAsset(fullName)
    renderAssetList()
    showMessage(`🗑️ 已刪除素材「${name}」`)
    overlay.remove()
  })
  overlay.querySelector('.btn-cancel-delete').addEventListener('click', () => overlay.remove())
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove()
  })
  document.body.appendChild(overlay)
}

function insertAtCursor(text) {
  const { from, to } = editor.state.selection.main
  editor.dispatch({ changes: { from, to, insert: text } })
  editor.focus()
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c])
}

btnUpload.addEventListener('click', () => fileUpload.click())

fileUpload.addEventListener('change', async () => {
  for (const file of fileUpload.files) {
    const dataUrl = await fileToDataUrl(file)
    addUploadedAsset(file.name, dataUrl)
  }
  fileUpload.value = ''
  renderAssetList()
})

// 啟動時讀取 assets/ 資料夾清單
loadFolderAssets().then(() => {
  if (!assetPanel.hidden) renderAssetList()
})

// ── 像素畫編輯器（第 16-17 步）────────────
const btnDraw = document.querySelector('#btn-draw')
btnDraw.addEventListener('click', () => {
  openPixelEditor({ onSaved: renderAssetList })
})

// ── 符號面板（方向鍵等難打的符號）─────────
const SYMBOLS = ['←', '→', '↑', '↓', '空白', '（', '）', '，', '。', '！', '？', '：', '；', '「', '」', '～']

const btnSymbols = document.querySelector('#btn-symbols')
const symbolPop = document.createElement('div')
symbolPop.className = 'symbol-popover'
symbolPop.hidden = true
document.body.appendChild(symbolPop)

for (const s of SYMBOLS) {
  const b = document.createElement('button')
  b.textContent = s
  b.title = '按我插入：' + s
  b.addEventListener('click', () => {
    insertAtCursor(s)
  })
  symbolPop.appendChild(b)
}

btnSymbols.addEventListener('click', (e) => {
  e.stopPropagation()
  if (symbolPop.hidden) {
    const rect = btnSymbols.getBoundingClientRect()
    symbolPop.style.left = rect.left + 'px'
    symbolPop.style.top = (rect.bottom + 6) + 'px'
    symbolPop.hidden = false
  } else {
    symbolPop.hidden = true
  }
})

// 點其他地方就關掉符號面板
document.addEventListener('click', (e) => {
  if (!symbolPop.contains(e.target) && e.target !== btnSymbols) {
    symbolPop.hidden = true
  }
})

// ── 📧 聯絡作者按鈕 ──────────────────────────
const btnContact = document.querySelector('#btn-contact')
if (btnContact) {
  btnContact.addEventListener('click', () => {
    window.open('mailto:lushixiaotian@gmail.com?subject=遊戲繪本%20GameBook%20意見回饋', '_blank')
    showMessage('📧 已開啟郵件軟體（聯絡作者：lushixiaotian@gmail.com）')
  })
}

// ── 存檔按鈕（第 18 步）──────────────────
const btnSave = document.querySelector('#btn-save')
btnSave.addEventListener('click', () => {
  saveEditorNow()
  showMessage('💾 已存檔')
})

// ── 設定面板（第 20 步）──────────────────
const btnSettings = document.querySelector('#btn-settings')
btnSettings.addEventListener('click', openSettings)

function openSettings() {
  const overlay = document.createElement('div')
  overlay.className = 'modal-overlay'
  const s = getSettings()
  overlay.innerHTML = `
    <div class="modal settings-modal">
      <h3>⚙️ 設定</h3>
      <label class="set-row">更新速度
        <select class="set-fps">
          <option value="60" ${s.fps === 60 ? 'selected' : ''}>60（正常）</option>
          <option value="30" ${s.fps === 30 ? 'selected' : ''}>30（慢一點）</option>
          <option value="15" ${s.fps === 15 ? 'selected' : ''}>15（慢動作教學）</option>
        </select>
      </label>
      <label class="set-row">音量
        <input type="range" class="set-volume" min="0" max="100" value="${Math.round(s.volume * 100)}">
        <span class="set-volume-label">${Math.round(s.volume * 100)}%</span>
      </label>
      <label class="set-row">自動存檔
        <input type="checkbox" class="set-autosave" ${s.autosave ? 'checked' : ''}>
      </label>
      <div class="set-row">
        <button class="set-export">📤 匯出遊戲（zip）</button>
        <button class="set-import">📥 匯入遊戲</button>
      </div>
      <div class="set-row" style="margin-top:12px;padding-top:10px;border-top:1px solid #eee;font-size:13px;color:#666;justify-content:center;">
        📧 聯絡作者：<a href="mailto:lushixiaotian@gmail.com" target="_blank" style="color:#4caf50;font-weight:bold;">lushixiaotian@gmail.com</a>
      </div>
      <button class="pe-close">✖ 關閉</button>
      <input type="file" class="set-import-file" accept=".zip" hidden>
    </div>
  `
  document.body.appendChild(overlay)

  overlay.querySelector('.set-fps').addEventListener('change', (e) => {
    setSetting('fps', Number(e.target.value))
  })
  const volInput = overlay.querySelector('.set-volume')
  const volLabel = overlay.querySelector('.set-volume-label')
  volInput.addEventListener('input', () => {
    const v = Number(volInput.value)
    setSetting('volume', v / 100)
    volLabel.textContent = v + '%'
  })
  overlay.querySelector('.set-autosave').addEventListener('change', (e) => {
    setSetting('autosave', e.target.checked)
    if (e.target.checked) scheduleAutosave()
  })
  overlay.querySelector('.set-export').addEventListener('click', async () => {
    await exportGame(editor.state.doc.toString())
    showMessage('📤 已匯出 zip')
    overlay.remove()
  })
  const importInput = overlay.querySelector('.set-import-file')
  overlay.querySelector('.set-import').addEventListener('click', () => importInput.click())
  importInput.addEventListener('change', async () => {
    try {
      const result = await importGame(importInput.files[0])
      if (result.code) {
        editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: result.code } })
      }
      renderAssetList()
      showMessage(`✅ 匯入完成${result.assets.length ? '（素材 ' + result.assets.length + ' 個）' : ''}`)
      overlay.remove()
    } catch (err) {
      showMessage('⚠️ 匯入失敗：' + err.message)
    }
  })

  overlay.querySelector('.pe-close').addEventListener('click', () => overlay.remove())
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove()
  })
}

// ── 📢 版本更新彈窗 ─────────────────────────
const btnChangelog = document.querySelector('#btn-changelog')
if (btnChangelog) {
  btnChangelog.addEventListener('click', openChangelog)
}

function openChangelog() {
  const overlay = document.createElement('div')
  overlay.className = 'modal-overlay'
  overlay.innerHTML = `
    <div class="modal changelog-modal">
      <div class="changelog-header">
        <h3>📢 版本更新紀錄</h3>
        <span class="version-badge">v1.2 最新版</span>
      </div>
      <div class="changelog-body">
        <h4 style="margin: 0 0 10px 0; color: #4caf50; border-bottom: 2px solid #e8f5e9; padding-bottom: 6px; font-size: 15px;">🚀 v1.2 重大更新</h4>
        <div class="changelog-item">
          <div class="title">👯 多實例與群體碰撞支援</div>
          <div class="desc">同名角色（如多個「金幣」）不再互相覆蓋！且 <code>碰到("金幣")</code> 現在會直接回傳被碰到的物件，支援 <code>目標 = 貓.碰到("金幣")</code> 輕鬆針對單一物件刪除。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🛡️ 防連發與隱藏碰撞優化</div>
          <div class="desc">角色 <code>隱藏()</code> 或 <code>刪除()</code> 後，碰撞判定立刻失效！不再會發生金幣吃掉後音效還一直叫的靈異現象。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🦘 物理重力：防連跳機制</div>
          <div class="desc">修正長按空白鍵會讓角色「左腳踩右腳」飛上外太空的 Bug，現在 <code>跳()</code> 一定會乖乖落地才能再次起跳了！</div>
        </div>
        <div class="changelog-item">
          <div class="title">📚 教學升級：全新範例遊戲庫</div>
          <div class="desc">在「📖 教學」的第四分頁中，新增下拉式選單提供三種實用範例（吃金幣、跳躍閃避、打怪收集），一鍵複製直接玩！</div>
        </div>

        <h4 style="margin: 24px 0 10px 0; color: #757575; border-bottom: 2px solid #f5f5f5; padding-bottom: 6px; font-size: 14px;">✨ v1.1 更新回顧</h4>
        <div class="changelog-item">
          <div class="title">🗑️ 新增「刪除物件」指令</div>
          <div class="desc">支援 <code>金幣.刪除()</code> 或 <code>刪除(金幣)</code>！同時支援 <code>移除</code>、<code>消滅</code>、<code>銷毀</code> 等同義詞。</div>
        </div>
        <div class="changelog-item">
          <div class="title">⌨️ 鍵盤大小寫與英文別名全通</div>
          <div class="desc"><code>按著("d")</code> 與 <code>按著("D")</code> 通通都能偵測！另外支援 <code>space</code>、<code>right</code>、<code>left</code>、<code>up</code>、<code>down</code> 等按鍵別名。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🎵 音效同名播放優化</div>
          <div class="desc">精準區分角色圖片與音效檔（如「金幣」圖片與「金幣」聲音），播放音效不再出錯。</div>
        </div>
        <div class="changelog-item">
          <div class="title">📖 全新教學與鍵盤對照表</div>
          <div class="desc">教學彈窗升級為四分頁，新增完整「鍵盤鍵位表」，查詢按鍵名稱更方便。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🧩 素材庫右鍵選單與刪除</div>
          <div class="desc">在素材卡片點擊右鍵可呼叫自訂選單，自訂上傳與畫圖素材支援右鍵刪除（帶防誤觸確認彈窗）。</div>
        </div>
        <div class="changelog-item">
          <div class="title">📧 聯絡作者功能</div>
          <div class="desc">新增 <code>📧 信箱</code> 按鈕，遇到問題或有新點子隨時可以一鍵發信給作者。</div>
        </div>
      </div>
      <button class="pe-close">✖ 關閉</button>
    </div>
  `
  overlay.querySelector('.pe-close').addEventListener('click', () => overlay.remove())
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove()
  })
  document.body.appendChild(overlay)
}

// ── 📖 教學（第 27 步）──────────────────
const btnTutorial = document.querySelector('#btn-tutorial')
btnTutorial.addEventListener('click', openTutorial)

// 範例遊戲庫：提供不同複雜度的寫法參考
const TUTORIAL_EXAMPLES = [
  {
    name: '🏃 第一支遊戲：吃金幣（基礎操作）',
    desc: '💡 方向鍵移動，碰到金幣播聲音。最基礎的遊戲架構！',
    code: `背景("草原")
音樂("遊樂園")
貓 = 角色("貓", 100, 200)
金幣 = 角色("金幣", 500, 200)

def 更新():
    if 按著("→"):
        貓.往右(5)
    if 貓.碰到(金幣):
        金幣.刪除()
        音效("金幣")
        文字("拿到金幣了！")`
  },
  {
    name: '🦘 動作遊戲：障礙閃避（跳躍與循環）',
    desc: '💡 障礙物會一直往左飛，按空白鍵讓角色跳起來躲避它！',
    code: `背景("天空")
狗 = 角色("狗", 100, 300)
石頭 = 角色("寶石", 600, 310)

def 更新():
    # 石頭一直往左滾，出界就回到右邊重新來
    石頭.往左(6)
    if 石頭.x < 0:
        石頭.位置(600, 310)
        
    # 按空白鍵跳躍
    if 按著("空白"):
        狗.跳()
        
    if 狗.碰到(石頭):
        音效("失敗")
        文字("碰！被砸到了！")
        石頭.刪除()`
  },
  {
    name: '⚔️ 冒險遊戲：打怪收集（多實例與群體碰撞）',
    desc: '💡 結合上下左右自由移動，與 v1.2 的「群體碰撞」。用變數接住被碰到的目標並獨立刪除。',
    code: `背景("沙漠")
英雄 = 角色("恐龍", 100, 200)

# 同時放三顆愛心
愛心1 = 角色("愛心", 300, 100)
愛心2 = 角色("愛心", 400, 300)
愛心3 = 角色("愛心", 500, 200)

def 更新():
    # 支援 WSAD 自由移動
    if 按著("w"): 英雄.往上(5)
    if 按著("s"): 英雄.往下(5)
    if 按著("a"): 英雄.往左(5)
    if 按著("d"): 英雄.往右(5)
    
    # 群體碰撞：只要碰到任何叫「愛心」的，就把「它」抓出來
    目標 = 英雄.碰到("愛心")
    if 目標:
        目標.刪除()
        音效("跳躍")`
  }
]

// 指令表：指令 / 做什麼 / 例子
const TUTORIAL_COMMANDS = [
  ['背景("草原")', '換背景圖片或顏色', '背景("海洋")'],
  ['角色("貓", 100, 100)', '放一個角色（後面的數字是位置）', '角色("恐龍", 300, 200)'],
  ['文字("你好！")', '畫面中間顯示文字', '文字("過關了！")'],
  ['音效("金幣")', '播一次聲音', '音效("跳躍")'],
  ['音樂("遊樂園")', '背景音樂一直播', '音樂("快樂")'],
  ['停音樂()', '把背景音樂停掉', '停音樂()'],
  ['def 更新():', '每秒一直重複跑的程式（下面要空 4 格）', 'def 更新():\n    貓.往右(1)'],
  ['按著("→")', '檢查鍵盤有沒有按這個鍵', '按著("空白")'],
  ['碰到(其他)', '有沒有碰到別的（真/假）', '貓.碰到(金幣)'],
  ['往右(10) / 往左 / 往上 / 往下', '角色移動幾步', '貓.往右(5)'],
  ['跳() 或 跳(高度)', '角色跳躍（括號內可填數字決定跳多高）', '貓.跳(80)'],
  ['隱藏() / 出現()', '角色藏起來 / 顯示出來', '金幣.隱藏()'],
  ['刪除() / 移除()', '把角色從遊戲中刪除/消滅', '金幣.刪除() 或 刪除(金幣)'],
  ['位置(100, 200)', '直接換到新位置', '金幣.位置(100, 200)'],
]

function openTutorial() {
  const overlay = document.createElement('div')
  overlay.className = 'modal-overlay'
  const cmdRows = TUTORIAL_COMMANDS.map(([cmd, what, eg]) => `
    <tr><td><code>${escapeHtml(cmd)}</code></td><td>${escapeHtml(what)}</td><td><code>${escapeHtml(eg)}</code></td></tr>
  `).join('')
  
  const egOptions = TUTORIAL_EXAMPLES.map((eg, i) => `<option value="${i}">${eg.name}</option>`).join('')

  overlay.innerHTML = `
    <div class="modal tut-modal">
      <h3>📖 教學</h3>
      <div class="tut-tabs">
        <button class="tut-tab active" data-tab="start">① 怎麼玩</button>
        <button class="tut-tab" data-tab="commands">② 指令表</button>
        <button class="tut-tab" data-tab="keys">③ 鍵盤鍵位</button>
        <button class="tut-tab" data-tab="example">④ 範例遊戲</button>
      </div>
      <div class="tut-page" data-page="start">
        <h4>第一步：寫程式</h4>
        <p>在左邊寫字的地方寫程式，就像在寫故事一樣：<br>
        <code>背景("草原")</code> 是「換上草原的背景」、<code>角色("貓", 100, 100)</code> 是「把貓放在畫面上」。</p>
        <h4>第二步：按 ▶ 執行</h4>
        <p>按下橘色的 <b>▶ 執行</b>，右邊就會開始跑你的遊戲！<br>
        遊戲在跑的時候，▶ 執行 會變成紅色的 <b>⏹ 停止</b>，按下去遊戲就停了。<br>
        <b>⏸ 暫停</b> 是暫停一下，再按一次繼續。</p>
        <h4>第三步：改程式，再按 ▶</h4>
        <p>每次改完程式，都要再按一次 ▶ 執行，遊戲才會用新的程式重來。</p>
        <h4>工具列小祕密</h4>
        <p>💾 存檔＝把程式存起來｜🎨 畫圖＝自己畫角色｜🧩 素材庫＝點圖片自動寫好指令<br>
        🔣 符號＝<code>→</code> <code>↑</code> 這些難打的符號｜⚙️＝設定＋匯出你的遊戲</p>
        <p class="tut-tip">💡 小提醒：括號要用半形 <code>(</code> <code>)</code>，打不出來可以按 🔣 符號。</p>
      </div>
      <div class="tut-page" data-page="commands" hidden>
        <table class="tut-table">
          <tr><th>指令</th><th>做什麼</th><th>例子</th></tr>
          ${cmdRows}
        </table>
        <p class="tut-tip">💡 每行指令都有「名字 + ( )」兩部分，<code>角色("貓", 100, 100)</code> 裡逗號後面可以加位置。</p>
      </div>
      <div class="tut-page" data-page="keys" hidden>
        <h4>⌨️ 支援的鍵盤按鍵對照表</h4>
        <p>在 <code>按著("按鍵名稱")</code> 括號內填入以下名稱，即可偵測玩家是否有按下該按鍵：</p>
        <table class="tut-table">
          <tr><th>鍵位類別</th><th>推薦寫法</th><th>其他相容寫法與說明</th></tr>
          <tr>
            <td><b>方向鍵</b></td>
            <td><code>"→"</code> <code>"←"</code> <code>"↑"</code> <code>"↓"</code></td>
            <td><code>"right"</code> <code>"left"</code> <code>"up"</code> <code>"down"</code><br><span style="color:#666">（可用工具列 🔣 符號按鈕一鍵貼上）</span></td>
          </tr>
          <tr>
            <td><b>空白鍵</b></td>
            <td><code>"空白"</code> 或 <code>"空白鍵"</code></td>
            <td><code>"space"</code> 或 <code>" "</code></td>
          </tr>
          <tr>
            <td><b>英文字母鍵</b></td>
            <td><code>"w"</code> <code>"a"</code> <code>"s"</code> <code>"d"</code> 等</td>
            <td><code>"a"</code> ~ <code>"z"</code> 皆可使用<br><span style="color:#666">（大小寫通用，如 <code>"d"</code> 與 <code>"D"</code> 效果相同）</span></td>
          </tr>
          <tr>
            <td><b>數字鍵</b></td>
            <td><code>"1"</code> <code>"2"</code> <code>"3"</code> 等</td>
            <td><code>"0"</code> ~ <code>"9"</code> 皆支援</td>
          </tr>
          <tr>
            <td><b>常用功能鍵</b></td>
            <td><code>"Enter"</code> <code>"Shift"</code> <code>"Ctrl"</code></td>
            <td><code>"Enter"</code>（或 <code>"回車"</code>）、<code>"Shift"</code>、<code>"Ctrl"</code>、<code>"Alt"</code>、<code>"Esc"</code></td>
          </tr>
        </table>
        <p class="tut-tip">💡 提示：在遊戲執行時按下這些按鍵，<code>按著("鍵位")</code> 就會觸發！</p>
      </div>
      <div class="tut-page" data-page="example" hidden>
        <div style="display: flex; gap: 10px; align-items: center; margin-bottom: 10px;">
          <strong>挑選範例：</strong>
          <select id="tut-eg-select" style="padding: 4px 8px; border-radius: 6px; border: 1px solid #ccc; font-size: 14px;">
            ${egOptions}
          </select>
        </div>
        <p class="tut-tip" id="tut-eg-desc">${TUTORIAL_EXAMPLES[0].desc}</p>
        <pre class="tut-code" id="tut-eg-code">${escapeHtml(TUTORIAL_EXAMPLES[0].code)}</pre>
        <button class="tut-copy">📋 複製到編輯器</button>
      </div>
      <button class="pe-close">✖ 關閉</button>
    </div>
  `
  overlay.querySelectorAll('.tut-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      overlay.querySelectorAll('.tut-tab').forEach((b) => b.classList.toggle('active', b === btn))
      overlay.querySelectorAll('.tut-page').forEach((p) => { p.hidden = p.dataset.page !== btn.dataset.tab })
    })
  })

  // 範例切換邏輯
  const sel = overlay.querySelector('#tut-eg-select')
  const descEl = overlay.querySelector('#tut-eg-desc')
  const codeEl = overlay.querySelector('#tut-eg-code')
  sel.addEventListener('change', () => {
    const eg = TUTORIAL_EXAMPLES[sel.value]
    descEl.textContent = eg.desc
    codeEl.innerHTML = escapeHtml(eg.code)
  })

  overlay.querySelector('.tut-copy').addEventListener('click', () => {
    const eg = TUTORIAL_EXAMPLES[sel.value]
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: eg.code } })
    showMessage('📋 範例已貼進編輯器，按 ▶ 執行！')
    overlay.remove()
  })

  overlay.querySelector('.pe-close').addEventListener('click', () => overlay.remove())
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove()
  })
  document.body.appendChild(overlay)
}
