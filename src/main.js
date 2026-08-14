import { EditorView, basicSetup } from 'codemirror'
import { python } from '@codemirror/lang-python'
import { indentUnit } from '@codemirror/language'
import { Decoration, keymap } from '@codemirror/view'
import { StateEffect, StateField } from '@codemirror/state'
import { indentWithTab } from '@codemirror/commands'
import { inject } from '@vercel/analytics'
import { loadPyodide } from 'pyodide'
import { GameWorld } from './game.js'
import { createGameApi, PYTHON_BOOTSTRAP } from './api.js'
import { getSettings, setSetting } from './settings.js'
import { exportGame, importGame } from './io.js'
import {
  loadFolderAssets,
  getAssetList,
  addUploadedAsset,
  updateUploadedAssetCategory,
  removeUploadedAsset,
  isUploadedAsset,
  fileToDataUrl,
  baseName,
} from './assets.js'
import { openPixelEditor } from './pixeleditor.js'
import { SceneController, createUniqueVariable, parseScene, sceneInsertPosition } from './scene.js'
import { translateError } from './errors.js'
import './style.css'

inject()

// ── 初始範例程式（孩子打開就看到的第一支程式）──────────
const SAMPLE_CODE = `背景("草原")
貓 = 角色("貓", x=100, y=100, 大小=32)

貓.使用方向鍵(速度=180)
`

// ── 程式碼編輯器 ───────────────────────────
const SAVE_KEY = 'gamebook:editor'
let saveTimer = null
let sceneTimer = null
let sceneController = null

const setSceneCodeHighlight = StateEffect.define()
const sceneCodeHighlightField = StateField.define({
  create() {
    return Decoration.none
  },
  update(highlights, transaction) {
    highlights = highlights.map(transaction.changes)
    for (const effect of transaction.effects) {
      if (!effect.is(setSceneCodeHighlight)) continue
      const decorations = effect.value.map((position) =>
        Decoration.line({ class: 'cm-scene-code-highlight' }).range(position)
      )
      highlights = Decoration.set(decorations, true)
    }
    return highlights
  },
  provide(field) {
    return EditorView.decorations.from(field)
  },
})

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

function scheduleSceneRefresh() {
  if (!sceneController || !sceneController.active) return
  clearTimeout(sceneTimer)
  sceneTimer = setTimeout(() => sceneController.refresh(), 180)
}

const editor = new EditorView({
  parent: document.querySelector('#editor'),
  extensions: [
    basicSetup,
    python(),
    keymap.of([indentWithTab]),   // Tab = 縮排
    indentUnit.of('    '),        // Python 慣用 4 空格縮排
    sceneCodeHighlightField,
    EditorView.lineWrapping,
    EditorView.theme({
      '&': { height: '100%' },
      '.cm-scroller': { overflow: 'auto' },
    }),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        scheduleAutosave()
        scheduleSceneRefresh()
      }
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
  // 編輯器聚焦時或遊戲中輸入框聚焦時：按鍵交給打字
  if (editorFocused() || (world && world.focusedInput)) return
  if (e.key === ' ' || e.key.startsWith('Arrow')) e.preventDefault()
  pressedKeys.add(e.key)
  if (e.key.length === 1) {
    pressedKeys.add(e.key.toLowerCase())
    pressedKeys.add(e.key.toUpperCase())
  }
})

window.addEventListener('keyup', (e) => {
  if (!editorFocused() && (!world || !world.focusedInput)) {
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

// 隱藏的 DOM input 橋接元件（支援中文 IME 組字輸入）
const hiddenInput = document.createElement('input')
hiddenInput.id = 'game-hidden-input'
hiddenInput.type = 'text'
hiddenInput.autocomplete = 'off'
hiddenInput.autocorrect = 'off'
hiddenInput.autocapitalize = 'off'
hiddenInput.spellcheck = false
hiddenInput.style.cssText = 'position:fixed;opacity:0;pointer-events:none;left:-9999px;top:-9999px;width:1px;height:1px;z-index:-1;'
document.body.appendChild(hiddenInput)

world.onInputFocus = (item) => {
  pressedKeys.clear()
  hiddenInput.value = item.valueText || ''
  hiddenInput.focus()
  hiddenInput.select()
}

world.onInputBlur = () => {
  hiddenInput.blur()
}

hiddenInput.addEventListener('input', () => {
  if (world.focusedInput) {
    world.focusedInput.valueText = hiddenInput.value
    world.render()
  }
})

hiddenInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === 'Escape') {
    world.blurInput()
  }
})

hiddenInput.addEventListener('blur', () => {
  if (world.focusedInput) {
    world.blurInput()
  }
})

world.render()
const gameApi = createGameApi(world, pressedKeys)

function highlightSceneCode(ranges, scroll = true) {
  const doc = editor.state.doc
  const positions = new Set()
  for (const range of ranges || []) {
    const from = Math.max(0, Math.min(doc.length, range.from ?? 0))
    const to = Math.max(from, Math.min(doc.length, range.to ?? from))
    let line = doc.lineAt(from)
    while (true) {
      positions.add(line.from)
      if (line.to >= to || line.number >= doc.lines) break
      line = doc.line(line.number + 1)
    }
  }
  const sorted = [...positions].sort((a, b) => a - b)
  const effects = [setSceneCodeHighlight.of(sorted)]
  if (scroll && sorted.length) effects.push(EditorView.scrollIntoView(sorted[0], { y: 'center' }))
  editor.dispatch({ effects })
}

sceneController = new SceneController({
  canvas,
  world,
  getCode: () => editor.state.doc.toString(),
  replaceRange: (from, to, insert) => {
    editor.dispatch({ changes: { from, to, insert } })
  },
  replaceChanges: (changes) => {
    editor.dispatch({ changes })
  },
  showMessage,
  onSelectionChange: highlightSceneCode,
})

// Debug 視窗：你在瀏覽器按 F12 就能測試（例：window.__gamebook.world.addSprite('貓', null, 100, 100); window.__gamebook.world.render()）
world.onTriggerCallback = (cbId, ...args) => {
  try {
    const triggerFn = pyodide?.globals?.get('_gb_trigger_cb')
    if (triggerFn) {
      triggerFn(cbId, ...args)
    }
  } catch (err) {
    showMessage('⚠️ ' + translateError(err, pyodide))
    stopGame()
  }
}
window.__gamebook = { world, editor, gameApi, exportGame, importGame, getAssetList }
window.render_game_to_text = () => JSON.stringify({
  coordinateSystem: 'origin top-left; x right; y down; canvas 640x480',
  mode: sceneController.active ? 'scene' : 'game',
  background: world.background.image ? 'image' : world.background.color,
  sprites: [...world.sprites].filter((item) => item.visible).map((item) => ({
    name: item.name, x: item.x, y: item.y, width: item.w, height: item.h,
    arrowControlSpeed: item.arrowControlSpeed || 0,
    controlKeys: item.controlKeys,
    velocity: {
      x: (item.velocityX || 0) + (item.controlVelocityX || 0),
      y: (item.velocityY || 0) + (item.controlVelocityY || 0),
    },
    boundary: item.bounceOnEdge ? 'bounce' : (item.stayOnScreen ? 'stay' : null),
    speech: item.speech?.text || null,
  })),
  texts: world.texts.filter((item) => item.visible).map((item) => ({
    text: item.text, x: item.x, y: item.y, size: item.size, color: item.color,
  })),
  ui: world.uiElements.filter((item) => item.visible).map((item) => ({
    type: item.type, label: item.label,
    text: item.valueText != null ? item.valueText : item.label,
    placeholder: item.placeholder || null,
    focused: world.focusedInput === item,
    x: item.x, y: item.y, width: item.w, height: item.h,
    value: item.value, checked: item.checked, selected: item.options?.[item.selectedIndex] || null,
    color: item.tintColor || '原色',
  })),
  movement: world.movementState(),
  hud: world.hudState(),
})
window.advanceTime = (milliseconds = 1000 / 60) => {
  world.updateMovementQueue(Number(milliseconds) / 1000)
  world.updateAutonomousMovement(Number(milliseconds) / 1000)
  world.updatePlayerControls(pressedKeys, Number(milliseconds) / 1000)
  world.updateBoundaries()
  world.updateCollisionDeleteRules()
  world.updateEventCollisions()
  world.updateEventKeys(pressedKeys)
  world.updateSpeech(Number(milliseconds) / 1000)
  world.updateHud(Number(milliseconds) / 1000)
  world.render()
  if (sceneController.active) world.renderSelection(sceneController.selected)
}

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
  sceneController.setActive(false)
  try {
    clearGlobals()
    world.clear()   // 每次執行從乾淨的世界開始
    gameApi.reset_runtime()
    gameApi.stop_music()   // 舊的音樂不帶進新的一局
    pyodide.globals.set('__gb', gameApi)   // 讓 Python 端可以呼叫 JS
    await pyodide.runPythonAsync(PYTHON_BOOTSTRAP)   // 註冊中文指令與迴圈守護
    pyodide.globals.set('__gb_user_code', code)
    await pyodide.runPythonAsync('_gb_run_code(__gb_user_code)')
    // 第 9 階段：若有定義 def 開始() / def start()，在遊戲開始時由引擎呼叫一次
    const startFn = pyodide.runPython(`'開始' if '開始' in globals() else ('start' if 'start' in globals() else '')`)
    if (startFn) {
      await pyodide.runPythonAsync(`${startFn}()`)
    }
    editor.contentDOM.blur()   // 鍵盤交給遊戲，不在編輯器裡移動游標
    btnRun.blur()
    startLoop()   // 第 10 步：開始遊戲迴圈（def 更新() 會一直跑）
    gameActive = true
    btnRun.textContent = '⏹ 停止'
    btnRun.title = '停止遊戲'
    btnRun.classList.add('running')
    showMessage('✅ 執行完畢')
  } catch (err) {
    showMessage('⚠️ ' + translateError(err, pyodide))
    sceneController.setActive(true)
    sceneController.refresh()
  }
})

world.onRestart = () => {
  stopGame()
  btnRun.click()
}

// 停止遊戲：回到「還沒執行」的狀態（執行/停止 兩態切換）
function stopGame() {
  world.blurInput()
  stopLoop()          // 停止遊戲迴圈（也會還原暫停按鈕）
  world.clearMovementQueue()
  gameApi.stop_music()   // 遊戲停了，音樂也停
  gameApi.reset_runtime()
  gameActive = false
  btnRun.textContent = '▶ 執行'
  btnRun.title = '執行'
  btnRun.classList.remove('running')
  sceneController.setActive(true)
  sceneController.refresh()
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

// ── 第 10 步：遊戲迴圈（def 更新() 每秒跑 fps 次）──
let loopRunning = false
let loopRafId = 0
let lastTick = 0
let updating = false
let gameActive = false   // 遊戲是否執行中（執行按鈕的兩態切換）
let activeUiPointer = null

canvas.addEventListener('pointerdown', (event) => {
  if (!gameActive || event.button !== 0) return
  const rect = canvas.getBoundingClientRect()
  const x = (event.clientX - rect.left) * canvas.width / rect.width
  const y = (event.clientY - rect.top) * canvas.height / rect.height
  const target = world.hitTestAt(x, y)
  if (target) {
    activeUiPointer = { pointerId: event.pointerId, target }
    canvas.setPointerCapture(event.pointerId)
    if (target.type === 'slider') world.dragUiAt(target, x)
  }
})

canvas.addEventListener('pointermove', (event) => {
  if (!gameActive || !activeUiPointer || event.pointerId !== activeUiPointer.pointerId) return
  const rect = canvas.getBoundingClientRect()
  const x = (event.clientX - rect.left) * canvas.width / rect.width
  world.dragUiAt(activeUiPointer.target, x)
})

function releaseUiPointer(event) {
  if (!gameActive) return
  if (event.type === 'pointerup') {
    const rect = canvas.getBoundingClientRect()
    const x = (event.clientX - rect.left) * canvas.width / rect.width
    const y = (event.clientY - rect.top) * canvas.height / rect.height
    world.clickAt(x, y)
  }
  activeUiPointer = null
}

canvas.addEventListener('pointerup', releaseUiPointer)
canvas.addEventListener('pointercancel', releaseUiPointer)

function fpsInterval() {
  const fps = getSettings().fps || 30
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
      const elapsed = Math.min(100, now - lastTick)
      lastTick = now - (now - lastTick) % interval
      updating = true
      try {
        world.updateMovementQueue(elapsed / 1000)
        world.updateAutonomousMovement(elapsed / 1000)
        world.updatePlayerControls(pressedKeys, elapsed / 1000)
        world.updateBoundaries()
        world.updateCollisionDeleteRules()
        world.updateEventCollisions()
        world.updateEventKeys(pressedKeys)
        world.updateSpeech(elapsed / 1000)
        world.updateHud(elapsed / 1000)
        // 呼叫 Python 的 更新(秒差) / update(dt)（每幀重設迴圈計數器；沒定義就略過；遊戲結束則不繼續呼叫）
        pyodide.runPython('_gb_reset_loop_counter()')
        const updateName = pyodide.runPython(`'更新' if '更新' in globals() else ('update' if 'update' in globals() else '')`)
        if (updateName && !world.hasPendingMovement() && !world.isGameOver()) {
          const dt = Math.min(0.1, elapsed / 1000)
          await pyodide.runPythonAsync(`_gb_call_lifecycle_update(${dt})`)
        }
        world.render()
      } catch (err) {
        showMessage('⚠️ 更新() 出錯了：' + translateError(err, pyodide))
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
    gameApi.pause_runtime()
    btnPause.textContent = '▶ 繼續'
  } else {
    btnPause.textContent = '⏸ 暫停'
    gameApi.resume_runtime()
    startLoop()
  }
})

// ── 素材庫面板（第 13-15 步 + 分類版）────────
const assetPanel = document.querySelector('#asset-panel')
const assetListEl = document.querySelector('#asset-list')
const btnAssets = document.querySelector('#btn-assets')
const uiPanel = document.querySelector('#ui-panel')
const btnUi = document.querySelector('#btn-ui')
const uiLabel = document.querySelector('#ui-label')
const btnUpload = document.querySelector('#btn-upload')
const fileUpload = document.querySelector('#file-upload')

btnAssets.addEventListener('click', () => {
  assetPanel.hidden = !assetPanel.hidden
  if (!assetPanel.hidden) {
    uiPanel.hidden = true
    renderAssetList()
  }
})

btnUi.addEventListener('click', () => {
  uiPanel.hidden = !uiPanel.hidden
  if (!uiPanel.hidden) {
    assetPanel.hidden = true
    uiLabel.focus()
    uiLabel.select()
  }
})

document.querySelectorAll('[data-ui-type]').forEach((button) => {
  button.addEventListener('click', () => addUiFromPanel(button.dataset.uiType))
})

// 素材右鍵選單
const assetContextMenu = document.createElement('div')
assetContextMenu.className = 'asset-context-menu'
assetContextMenu.hidden = true
document.body.appendChild(assetContextMenu)

document.addEventListener('click', () => {
  assetContextMenu.hidden = true
})

// 分組：背景 / 角色 / UI 圖片 / 音效 / 音樂。點擊插入的指令依分類不同：
//   背景 → 背景("草原")，角色 → 角色("狗")，音效 → 音效("點擊")，音樂 → 音樂("遊樂園")
function renderAssetList() {
  const list = getAssetList()
  assetListEl.innerHTML = ''
  if (list.length === 0) {
    assetListEl.innerHTML = '<div style="grid-column:1/-1;color:#888;font-size:13px">素材庫是空的～<br>把圖片放進 assets/背景/ 或 assets/角色/，或按 📁 上傳</div>'
    return
  }
  const groups = [
    { key: '背景', title: '🖼️ 背景', command: (n) => `背景("${n}")`, sceneAction: 'background', match: (a) => a.kind !== 'audio' && (a.category || '角色') === '背景' },
    { key: '角色', title: '🐱 角色', command: (n) => `角色("${n}")`, sceneAction: 'sprite', match: (a) => a.kind !== 'audio' && (a.category || '角色') === '角色' },
    { key: 'UI 圖片', title: '🪧 UI 圖片', command: (n) => `圖片("${n}", 272, 192, 96, 96)`, match: (a) => a.kind !== 'audio' && a.category === 'UI 圖片' },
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
        const name = baseName(asset.name)
        if (g.sceneAction === 'sprite') {
          addSpriteFromAsset(name)
        } else if (g.sceneAction === 'background') {
          setBackgroundFromAsset(name)
        } else {
          insertAtCursor(g.command(name))
        }
      })

      // 右鍵自訂選單（選項 A + 方案 1：僅自訂上傳/繪製素材可刪除）
      card.addEventListener('contextmenu', (e) => {
        e.preventDefault()
        e.stopPropagation()
        const uploaded = isUploadedAsset(asset.name)
        const name = baseName(asset.name)

        assetContextMenu.innerHTML = ''
        if (uploaded) {
          const changeItem = document.createElement('div')
          changeItem.className = 'ctx-item'
          changeItem.textContent = `🏷️ 變更分類（目前：${asset.category || (asset.kind === 'audio' ? '音效' : '角色')}）`
          changeItem.addEventListener('click', () => {
            assetContextMenu.hidden = true
            openAssetCategoryEditor(asset)
          })
          assetContextMenu.appendChild(changeItem)

          const deleteItem = document.createElement('div')
          deleteItem.className = 'ctx-item danger'
          deleteItem.innerHTML = `🗑️ 刪除素材「${escapeHtml(name)}」`
          deleteItem.addEventListener('click', () => {
            assetContextMenu.hidden = true
            confirmDeleteAsset(asset.name)
          })
          assetContextMenu.appendChild(deleteItem)
        } else {
          const item = document.createElement('div')
          item.className = 'ctx-item disabled'
          item.innerHTML = '🔒 系統內建素材（不可修改）'
          assetContextMenu.appendChild(item)
        }

        assetContextMenu.style.left = Math.min(e.clientX, window.innerWidth - 180) + 'px'
        assetContextMenu.style.top = Math.min(e.clientY, window.innerHeight - 60) + 'px'
        assetContextMenu.hidden = false
      })

      assetListEl.appendChild(card)
    }
  }
}

function insertSceneLine(line) {
  const code = editor.state.doc.toString()
  const at = sceneInsertPosition(code)
  const needsLeadingBreak = at > 0 && code[at - 1] !== '\n'
  const insert = (needsLeadingBreak ? '\n' : '') + line + '\n'
  editor.dispatch({
    changes: { from: at, to: at, insert },
    selection: { anchor: at + insert.length },
  })
}

function addSpriteFromAsset(name) {
  const code = editor.state.doc.toString()
  const variable = createUniqueVariable(code, name)
  const count = parseScene(code).sprites.length
  const x = 80 + (count * 44) % 440
  const y = 80 + (Math.floor(count / 10) * 52) % 300
  insertSceneLine(`${variable} = 角色(${JSON.stringify(name)}, x=${x}, y=${y}, 大小=32)`)
  showMessage(`🐱 已把「${name}」放進場景，可以直接拖曳它`)
}

function addUiFromPanel(type) {
  const code = editor.state.doc.toString()
  const scene = parseScene(code)
  const label = uiLabel.value.trim()
  const index = scene.uis.length + scene.texts.length
  const x = 180 + (index * 28) % 180
  const y = 100 + (index * 46) % 260
  if (type === 'text') {
    const variable = createUniqueVariable(code, '文字標籤')
    insertSceneLine(`${variable} = 文字(${JSON.stringify(label || '文字')}, x=${x + 80}, y=${y + 28}, 大小=24, 顏色="#333333")`)
    showMessage(`🔤 已加入文字「${label || '文字'}」，可以在 Scene 拖曳或縮放`)
    return
  }
  const configs = {
    input: { command: '輸入框', base: '輸入欄', label: '請輸入文字', width: 220, height: 46, icon: '▭' },
    button: { command: '按鈕', base: '按鈕元件', label: '按鈕', width: 180, height: 56, icon: '🟧' },
    image: { command: '圖片', base: '圖片元件', label: '貓', width: 96, height: 96, icon: '🖼️' },
    panel: { command: '面板', base: '面板元件', label: '選單', width: 300, height: 220, icon: '▣' },
    checkbox: { command: '勾選框', base: '勾選項目', label: '開啟音效', width: 180, height: 42, icon: '☑' },
    slider: { command: '滑桿', base: '滑桿元件', label: '音量', width: 220, height: 52, icon: '🎚️' },
    progress: { command: '進度條', base: '進度元件', label: '血量', width: 220, height: 42, icon: '🟩' },
    dialog: { command: '對話框', base: '對話元件', label: '你好！', width: 280, height: 100, icon: '💬' },
    options: { command: '選項按鈕', base: '選項元件', label: '簡單 / 普通 / 困難', width: 300, height: 52, icon: '◉' },
    list: { command: '清單', base: '清單元件', label: '貓 / 狗 / 兔子', width: 220, height: 48, icon: '⌄' },
    toast: { command: '提示框', base: '提示元件', label: '過關！', width: 240, height: 56, icon: '✨' },
  }
  const config = configs[type]
  if (!config) return
  const variable = createUniqueVariable(code, config.base)
  const content = label || config.label
  insertSceneLine(`${variable} = ${config.command}(${JSON.stringify(content)}, x=${x}, y=${y}, 寬度=${config.width}, 高度=${config.height})`)
  showMessage(`${config.icon} 已加入${config.command}「${content}」`)
}

function setBackgroundFromAsset(name) {
  const code = editor.state.doc.toString()
  const lines = code.split('\n')
  let offset = 0
  for (const line of lines) {
    if (!/^\s/.test(line) && /^背景\s*\(/.test(line)) {
      editor.dispatch({ changes: { from: offset, to: offset + line.length, insert: `背景(${JSON.stringify(name)})` } })
      showMessage(`🖼️ 場景背景已換成「${name}」`)
      return
    }
    offset += line.length + 1
  }
  insertSceneLine(`背景(${JSON.stringify(name)})`)
  showMessage(`🖼️ 場景背景已換成「${name}」`)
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
  overlay.querySelector('.btn-confirm-delete').addEventListener('click', async () => {
    const removed = await removeUploadedAsset(fullName)
    if (removed) {
      renderAssetList()
      showMessage(`🗑️ 已刪除素材「${name}」`)
    } else {
      showMessage('⚠️ 素材刪除失敗，請再試一次')
    }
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
  const files = [...fileUpload.files]
  fileUpload.value = ''
  if (!files.length) return
  try {
    const pending = await Promise.all(files.map(prepareUploadedAsset))
    openUploadCategoryDialog(pending)
  } catch (error) {
    showMessage(`⚠️ 素材讀取失敗：${error.message}`)
  }
})

function mediaDetails(file, dataUrl) {
  if (file.type.startsWith('image/')) {
    return new Promise((resolve) => {
      const image = new Image()
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
      image.onerror = () => resolve({ width: 0, height: 0 })
      image.src = dataUrl
    })
  }
  if (file.type.startsWith('audio/')) {
    return new Promise((resolve) => {
      const audio = new Audio()
      audio.preload = 'metadata'
      audio.onloadedmetadata = () => resolve({ duration: Number.isFinite(audio.duration) ? audio.duration : 0 })
      audio.onerror = () => resolve({ duration: 0 })
      audio.src = dataUrl
    })
  }
  return Promise.resolve({})
}

function recommendAssetCategory(file, details) {
  const name = file.name.toLowerCase()
  if (file.type.startsWith('audio/')) {
    if (/bgm|music|音樂|背景音/.test(name) || details.duration >= 20) {
      return { category: '音樂', reason: details.duration ? `音訊長度 ${Math.round(details.duration)} 秒` : '檔名像背景音樂' }
    }
    return { category: '音效', reason: details.duration ? `短音訊 ${Math.round(details.duration)} 秒` : '音訊檔案' }
  }
  if (/logo|icon|ui|button|標誌|圖示|按鈕/.test(name)) {
    return { category: 'UI 圖片', reason: '檔名像 Logo 或介面圖片' }
  }
  const ratio = details.height ? details.width / details.height : 1
  if (details.width >= 480 && ratio >= 1.25) {
    return { category: '背景', reason: `橫向圖片 ${details.width}×${details.height}` }
  }
  return { category: '角色', reason: details.width ? `圖片尺寸 ${details.width}×${details.height}` : '圖片檔案' }
}

async function prepareUploadedAsset(file) {
  const dataUrl = await fileToDataUrl(file)
  const details = await mediaDetails(file, dataUrl)
  const recommendation = recommendAssetCategory(file, details)
  return { file, dataUrl, details, ...recommendation }
}

function categoryOptions(kind, selected) {
  const options = kind === 'audio' ? ['音效', '音樂'] : ['角色', '背景', 'UI 圖片']
  return options.map((category) => `<option value="${category}"${category === selected ? ' selected' : ''}>${category}</option>`).join('')
}

function assetPreview(item) {
  if (item.file.type.startsWith('audio/')) return '<span class="upload-kind-icon">🎵</span>'
  return `<img src="${item.dataUrl}" alt="">`
}

function openUploadCategoryDialog(items) {
  const overlay = document.createElement('div')
  overlay.className = 'modal-overlay'
  overlay.innerHTML = `
    <div class="modal upload-category-modal">
      <div class="upload-modal-heading">
        <div><h3>📁 確認素材分類</h3><p>GameBook 已自動判斷，分類不對可以直接修改。</p></div>
        <button class="upload-modal-close" type="button" aria-label="關閉">×</button>
      </div>
      <div class="upload-category-list">
        ${items.map((item, index) => `
          <div class="upload-category-row" data-upload-index="${index}">
            <div class="upload-preview">${assetPreview(item)}</div>
            <div class="upload-file-info">
              <strong>${escapeHtml(baseName(item.file.name))}</strong>
              <small>自動判斷：${escapeHtml(item.reason)}</small>
            </div>
            <label>分類<select>${categoryOptions(item.file.type.startsWith('audio/') ? 'audio' : 'image', item.category)}</select></label>
          </div>`).join('')}
      </div>
      <div class="upload-modal-actions">
        <button class="upload-cancel" type="button">取消</button>
        <button class="upload-confirm" type="button">加入素材庫</button>
      </div>
    </div>`
  const close = () => overlay.remove()
  overlay.querySelector('.upload-modal-close').addEventListener('click', close)
  overlay.querySelector('.upload-cancel').addEventListener('click', close)
  overlay.addEventListener('click', (event) => { if (event.target === overlay) close() })
  overlay.querySelector('.upload-confirm').addEventListener('click', async () => {
    const confirmButton = overlay.querySelector('.upload-confirm')
    confirmButton.disabled = true
    confirmButton.textContent = '儲存中…'
    let success = 0
    for (const row of overlay.querySelectorAll('.upload-category-row')) {
      const item = items[Number(row.dataset.uploadIndex)]
      if (await addUploadedAsset(item.file.name, item.dataUrl, row.querySelector('select').value)) success++
    }
    close()
    renderAssetList()
    showMessage(success === items.length ? `✅ 已加入 ${success} 個素材` : '⚠️ 儲存空間不足，部分素材沒有加入')
  })
  document.body.appendChild(overlay)
}

function openAssetCategoryEditor(asset) {
  const overlay = document.createElement('div')
  overlay.className = 'modal-overlay'
  overlay.innerHTML = `
    <div class="modal asset-category-editor">
      <h3>🏷️ 變更素材分類</h3>
      <p>「${escapeHtml(baseName(asset.name))}」目前放在 <b>${escapeHtml(asset.category || (asset.kind === 'audio' ? '音效' : '角色'))}</b></p>
      <label>改成<select>${categoryOptions(asset.kind, asset.category)}</select></label>
      <div class="upload-modal-actions">
        <button class="upload-cancel" type="button">取消</button>
        <button class="upload-confirm" type="button">儲存分類</button>
      </div>
    </div>`
  const close = () => overlay.remove()
  overlay.querySelector('.upload-cancel').addEventListener('click', close)
  overlay.addEventListener('click', (event) => { if (event.target === overlay) close() })
  overlay.querySelector('.upload-confirm').addEventListener('click', async () => {
    const category = overlay.querySelector('select').value
    if (await updateUploadedAssetCategory(asset.name, category)) {
      renderAssetList()
      showMessage(`🏷️「${baseName(asset.name)}」已移到${category}`)
    }
    close()
  })
  document.body.appendChild(overlay)
}

// 啟動時讀取 assets/ 資料夾清單
loadFolderAssets().then(() => {
  if (!assetPanel.hidden) renderAssetList()
  sceneController.refresh()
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
          <option value="60" ${s.fps === 60 ? 'selected' : ''}>60（快一點）</option>
          <option value="30" ${s.fps === 30 ? 'selected' : ''}>30（預設）</option>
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
        <span class="version-badge">v1.5 最新版</span>
      </div>
      <div class="changelog-body">
        <h4 style="margin: 0 0 10px 0; color: #ff9800; border-bottom: 2px solid #fff3e0; padding-bottom: 6px; font-size: 15px;">🚀 v1.5 語法優化與教學系統大躍進</h4>
        
        <div class="changelog-item">
          <div class="title">🎓 九堂漸進教學課程</div>
          <div class="desc">全新「② 漸進教學」分頁，由「建立場景」到「遊戲引擎生命週期」，帶領初學者從零開始由淺入深掌握 Python 程式思維。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🎮 12 款精選小遊戲庫</div>
          <div class="desc">全新「⑤ 範例遊戲」分頁，收錄點擊變色龍、吃金幣、小狗跳躍、抓幽靈、賽車、接蘋果、乒乓球、恐龍跑酷、迷宮尋寶、神射手、UI 面板與太空巡航，隨選隨玩。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🎬 單行平滑動作佇列</div>
          <div class="desc"><code>角色.往右(100)</code> 與 <code>等待(0.5)</code> 自動依程式碼行數排隊播放平滑動畫，配合 <code>for</code>／<code>while</code> 迴圈能清楚看見每一步的移動過程！</div>
        </div>
        <div class="changelog-item">
          <div class="title">⌨️ 一行方向鍵玩家控制</div>
          <div class="desc"><code>角色.使用方向鍵(速度=200)</code> 或 <code>角色.使用按鍵(...)</code>，一行完成鍵盤連續控制，搭配 <code>留在畫面內()</code> 自動鎖定螢幕邊界。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🏆 Canvas 原生 HUD 與狀態</div>
          <div class="desc"><code>設定分數()</code>、<code>加分()</code>、<code>設定生命()</code>、<code>扣生命()</code>、<code>開始倒數()</code> 自動在畫布左上角呈現高質感 HUD，生命歸零或時間到自動彈出結算卡片。</div>
        </div>
        <div class="changelog-item">
          <div class="title">💬 對話氣泡與隨機數工具</div>
          <div class="desc"><code>角色.說("你好！", 秒數=2)</code> 自動在角色頭頂呈現對話氣泡；<code>隨機數(1, 10)</code>、<code>音效()</code> 與 <code>音樂()</code> 讓遊戲生動有趣。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🎯 事件導向回呼語法</div>
          <div class="desc">支援 <code>碰到時</code>、<code>點擊時</code>、<code>按鍵按下時</code>、<code>倒數結束時</code> 與 <code>生命歸零時</code>，當特定事件發生時才觸發函式，程式碼結構更漂亮。</div>
        </div>
        <div class="changelog-item">
          <div class="title">⚡ 遊戲引擎即時生命週期</div>
          <div class="desc">進階支援 <code>def 開始()</code> 初始化與 <code>def 更新(秒差)</code> 每幀即時運算，支援 delta time 秒差參數，打造流暢高階遊戲。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🛡️ 無窮迴圈安全守護（Loop Guard）</div>
          <div class="desc">智慧偵測並攔截忘記累加變數的 <code>while</code> 迴圈或爆量 <code>for</code> 迴圈，徹底告別瀏覽器凍結卡死！</div>
        </div>
        <div class="changelog-item">
          <div class="title">💡 兒童友善繁中錯誤指引</div>
          <div class="desc">漏打冒號、縮排沒對齊、if 裡誤用等號 <code>=</code>、找不到變數名稱或舊版語法誤用，編輯器均提供溫柔親切的修改建議。</div>
        </div>

        <h4 style="margin: 24px 0 10px 0; color: #4caf50; border-bottom: 2px solid #e8f5e9; padding-bottom: 6px; font-size: 14px;">⏱️ v1.4 時間與互動回顧</h4>
        <div class="changelog-item">
          <div class="title">🔁 每隔幾秒做一次與倒數計時</div>
          <div class="desc">新增 <code>每隔()</code>、<code>倒數()</code>、<code>時間到()</code> 與 <code>剩餘時間()</code>，可以製作起跑倒數與限時挑戰。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🧱 完整 UI 元件與 Scene 編輯</div>
          <div class="desc">新增輸入框、按鈕、面板、勾選框、滑桿、進度條、對話框、選項按鈕與清單；可在 Scene 拖曳、縮放與調色。</div>
        </div>

        <h4 style="margin: 24px 0 10px 0; color: #757575; border-bottom: 2px solid #f5f5f5; padding-bottom: 6px; font-size: 14px;">🎬 v1.3 ～ v1.1 歷史更新</h4>
        <div class="changelog-item">
          <div class="title">🖱️ Scene 雙向同步、多實例群體碰撞與 IndexedDB</div>
          <div class="desc">支援拖曳縮放即時回寫程式碼、同名角色群體碰撞、防連跳物理機制與大型音訊 IndexedDB 儲存。</div>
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

// ── 📖 教學與範例庫（第 27 步）──────────────────
const btnTutorial = document.querySelector('#btn-tutorial')
if (btnTutorial) {
  btnTutorial.addEventListener('click', openTutorial)
}

// ── 📖 九堂漸進課程（第 1 課 ~ 第 9 課）──────────────────
const TUTORIAL_LESSONS = [
  {
    title: '第一課：建立場景與角色',
    desc: '🌟 認識背景、角色與文字標題。使用「命名參數」指定 x、y、大小，一行指令做一件事，不需要 def 或縮排。',
    titleEn: 'Lesson 1: Create Scene & Sprite',
    descEn: '🌟 Background, sprite, and text title. Use named arguments without functions or indents.',
    code: `背景("草原")
貓 = 角色("貓", x=100, y=200, 大小=64)
標題 = 文字("歡迎來到 GameBook！", x=320, y=60, 大小=24, 顏色="#ff9800")`,
    codeEn: `background("草原")
cat = sprite("貓", x=100, y=200, size=64)
title = text("Welcome to GameBook!", x=320, y=60, size=24, color="#ff9800")`
  },
  {
    title: '第二課：依序動作與順序',
    desc: '🌟 單行動作會依由上而下的順序排隊播放。用「等待()」控制動作間隔節奏，最後說話並播放勝利音效。',
    titleEn: 'Lesson 2: Sequential Actions',
    descEn: '🌟 Actions queue and play one by one. Use wait() to control pacing, say() and play sound.',
    code: `背景("草原")
貓 = 角色("貓", x=100, y=100)

貓.往右(150)
等待(0.5)
貓.往下(100)
等待(0.5)
貓.說("我走到了！", 秒數=2)
音效("勝利")`,
    codeEn: `background("草原")
cat = sprite("貓", x=100, y=100)

cat.move_right(150)
wait(0.5)
cat.move_down(100)
wait(0.5)
cat.say("I arrived!", seconds=2)
sound("勝利")`
  },
  {
    title: '第三課：一行方向鍵控制',
    desc: '🌟 使用「角色.使用方向鍵()」直接綁定鍵盤控制，搭配「留在畫面內()」和「碰到就刪除()」完成吃金幣！',
    titleEn: 'Lesson 3: One-line Arrow Key Controls',
    descEn: '🌟 Use arrow keys directly, clamp to screen borders, and auto-collect coins on contact.',
    code: `背景("海洋")
貓 = 角色("貓", x=100, y=200)
金幣 = 角色("金幣", x=500, y=200)

貓.使用方向鍵(速度=200)
貓.留在畫面內()
貓.碰到就刪除(金幣)`,
    codeEn: `background("海洋")
cat = sprite("貓", x=100, y=200)
coin = sprite("金幣", x=500, y=200)

cat.use_arrow_keys(speed=200)
cat.stay_on_screen()
cat.delete_on_collision(coin)`
  },
  {
    title: '第四課：變數與遊戲分數',
    desc: '🌟 啟用畫布自動分數 HUD！用「設定分數()」與「加分()」，並在吃到金幣時跳躍與隨機移動。',
    titleEn: 'Lesson 4: Variables & Score HUD',
    descEn: '🌟 Auto canvas score HUD with set_score() and add_score(). Jump and reposition coin.',
    code: `背景("沙漠")
恐龍 = 角色("恐龍", x=100, y=300)
金幣 = 角色("金幣", x=500, y=300)

設定分數(0)
恐龍.使用方向鍵(速度=180)
恐龍.留在畫面內()

def 吃到金幣(目標):
    音效("金幣")
    加分(10)
    恐龍.跳(60)
    金幣.設定位置(隨機數(100, 500), 300)

恐龍.碰到時(金幣, 吃到金幣)`,
    codeEn: `background("沙漠")
dino = sprite("恐龍", x=100, y=300)
coin = sprite("金幣", x=500, y=300)

set_score(0)
dino.use_arrow_keys(speed=180)
dino.stay_on_screen()

def get_coin(target):
    sound("金幣")
    add_score(10)
    dino.jump(60)
    coin.set_position(random_number(100, 500), 300)

dino.on_collision(coin, get_coin)`
  },
  {
    title: '第五課：if / else 條件判斷',
    desc: '🌟 使用「隨機數(1, 10)」抽籤，搭配 if / else 條件判斷，讓角色依結果變換顏色與對話氣泡。',
    titleEn: 'Lesson 5: if / else Conditions',
    descEn: '🌟 Draw random number with random_number(1, 10), branching with if/else for sprite tint & speech.',
    code: `背景("夜晚")
貓 = 角色("貓", x=320, y=240, 大小=64)

數字 = 隨機數(1, 10)

if 數字 > 5:
    貓.顏色("#43a047")
    貓.說(f"抽到了 {數字}，大於 5！太棒了！")
    音效("勝利")
else:
    貓.顏色("#ef5350")
    貓.說(f"抽到了 {數字}，不大於 5～再試一次！")
    音效("失敗")`,
    codeEn: `background("夜晚")
cat = sprite("貓", x=320, y=240, size=64)

number = random_number(1, 10)

if number > 5:
    cat.set_color("#43a047")
    cat.say(f"Drew {number}, > 5! Great!")
    sound("勝利")
else:
    cat.set_color("#ef5350")
    cat.say(f"Drew {number}, <= 5! Try again!")
    sound("失敗")`
  },
  {
    title: '第六課：for 固定次數循環',
    desc: '🌟 使用「for 次數 in range(5):」重複執行。動作會平滑依序排隊，可清楚看見每一步的移動過程。',
    titleEn: 'Lesson 6: for Loop (Fixed Iterations)',
    descEn: '🌟 Repeat actions with for loop. Actions queue smoothly so each step is clearly animated.',
    code: `背景("天空")
小鳥 = 角色("鳥", x=60, y=240)

for 次數 in range(5):
    小鳥.往右(80)
    等待(0.3)
    音效("點擊")

小鳥.說("抵達終點！", 秒數=2)
音效("勝利")`,
    codeEn: `background("天空")
bird = sprite("鳥", x=60, y=240)

for count in range(5):
    bird.move_right(80)
    wait(0.3)
    sound("點擊")

bird.say("Reached finish line!", seconds=2)
sound("勝利")`
  },
  {
    title: '第七課：while 條件循環與安全保護',
    desc: '🌟 while 迴圈持續移動直到滿足條件。GameBook 內建計數守護（Loop Guard），防止無窮迴圈卡死瀏覽器。',
    titleEn: 'Lesson 7: while Loop & Safety Guard',
    descEn: '🌟 while loop repeats until condition met, with built-in freeze protection against infinite loops.',
    code: `背景("草原")
貓 = 角色("貓", x=60, y=200)
旗子 = 角色("寶石", x=520, y=200)

while 貓.取得X() < 480:
    貓.往右(60)
    等待(0.2)

貓.說("找到寶石了！")
音效("勝利")`,
    codeEn: `background("草原")
cat = sprite("貓", x=60, y=200)
flag = sprite("寶石", x=520, y=200)

while cat.get_x() < 480:
    cat.move_right(60)
    wait(0.2)

cat.say("Found the gem!")
sound("勝利")`
  },
  {
    title: '第八課：事件導向回呼語法',
    desc: '🌟 事件導向完整整合！學習「碰到時」、「點擊時」、「倒數結束時」與「生命歸零時」，發生特定事件才觸發。',
    titleEn: 'Lesson 8: Event-Driven Callbacks',
    descEn: '🌟 Complete event callbacks: on_collision, on_click, on_timer_end, on_zero_lives.',
    code: `背景("夜晚")
貓 = 角色("貓", x=100, y=200)
幽靈 = 角色("幽靈", x=500, y=200)
加分按鈕 = 按鈕("點我補血", x=240, y=360, 寬度=160, 高度=46)

設定分數(0)
設定生命(3)
開始倒數(15)

貓.使用方向鍵(速度=200)
貓.留在畫面內()
幽靈.持續往左(速度=80)
幽靈.碰到邊緣就反彈()

def 撞到幽靈(目標):
    音效("失敗")
    扣生命(1)
    貓.說("好痛！", 秒數=1)
    幽靈.設定位置(550, 隨機數(100, 300))

def 按鈕補血():
    音效("金幣")
    加分(1)

def 時間到():
    遊戲結束(f"時間到！獲得 {目前分數()} 分", 成功=True)

def 沒生命了():
    遊戲結束("生命值歸零，再接再厲！", 成功=False)

貓.碰到時(幽靈, 撞到幽靈)
加分按鈕.點擊時(按鈕補血)
倒數結束時(時間到)
生命歸零時(沒生命了)`,
    codeEn: `background("夜晚")
cat = sprite("貓", x=100, y=200)
ghost = sprite("幽靈", x=500, y=200)
add_btn = button("Click for +1 HP", x=240, y=360, width=160, height=46)

set_score(0)
set_lives(3)
start_timer(15)

cat.use_arrow_keys(speed=200)
cat.stay_on_screen()
ghost.keep_moving_left(speed=80)
ghost.bounce_on_edge()

def hit_ghost(target):
    sound("失敗")
    lose_life(1)
    cat.say("Ouch!", seconds=1)
    ghost.set_position(550, random_number(100, 300))

def btn_click():
    sound("金幣")
    add_score(1)

def on_timeout():
    game_over(f"Time up! Final score: {get_score()}", success=True)

def on_die():
    game_over("Zero lives! Try again!", success=False)

cat.on_collision(ghost, hit_ghost)
add_btn.on_click(btn_click)
on_timer_end(on_timeout)
on_zero_lives(on_die)`
  },
  {
    title: '第九課：遊戲引擎即時生命週期',
    desc: '🌟 進階篇：像真正遊戲引擎一樣，使用「def 開始()」初始化與「def 更新(秒差)」每幀即時更新遊戲邏輯。',
    titleEn: 'Lesson 9: Engine Real-Time Lifecycle',
    descEn: '🌟 Advanced: True game engine lifecycle using def start() and def update(dt) with delta time.',
    code: `背景("夜晚")

def 開始():
    global 玩家, 障礙
    玩家 = 角色("貓", x=100, y=240)
    障礙 = 角色("寶石", x=550, y=240)
    設定分數(0)

def 更新(秒差):
    # 障礙物每秒往左移動 120 像素
    障礙.設定位置(障礙.取得X() - 120 * 秒差, 障礙.取得Y())
    if 障礙.取得X() < 0:
        障礙.設定位置(600, 240)
        加分(1)

    # 即時按鍵控制
    if 按著("↑"):
        玩家.設定位置(玩家.取得X(), 玩家.取得Y() - 180 * 秒差)
    if 按著("↓"):
        玩家.設定位置(玩家.取得X(), 玩家.取得Y() + 180 * 秒差)

    if 玩家.碰到(障礙):
        音效("失敗")
        遊戲結束(f"最終得分：{目前分數()}", 成功=False)`,
    codeEn: `background("夜晚")

def start():
    global player, obstacle
    player = sprite("貓", x=100, y=240)
    obstacle = sprite("寶石", x=550, y=240)
    set_score(0)

def update(dt):
    # Obstacle moves left 120 px/s
    obstacle.set_position(obstacle.get_x() - 120 * dt, obstacle.get_y())
    if obstacle.get_x() < 0:
        obstacle.set_position(600, 240)
        add_score(1)

    # Real-time keyboard controls
    if key_down("up"):
        player.set_position(player.get_x(), player.get_y() - 180 * dt)
    if key_down("down"):
        player.set_position(player.get_x(), player.get_y() + 180 * dt)

    if player.collides(obstacle):
        sound("失敗")
        game_over(f"Final Score: {get_score()}", success=False)`
  }
]

// ── 🎮 範例遊戲庫（12 款由淺入深的可遊玩小遊戲）──────────────────
const TUTORIAL_EXAMPLES = [
  {
    name: '🌟 01 點擊變色龍（超簡易點擊）',
    desc: '💡 最簡單的點擊互動：點一下小貓變換顏色，並說出自己的新顏色！',
    nameEn: '🌟 01 Click Color Chameleon',
    descEn: '💡 Simplest click interaction: Tap the cat to change color and speech!',
    code: `背景("草原")
小貓 = 角色("貓", x=320, y=240, 大小=64)
文字("點擊小貓換顏色！", x=320, y=60, 大小=20, 顏色="#ff9800")

顏色清單 = ["紅色", "黃色", "綠色", "藍色", "紫色"]
計數 = 0

def 換顏色():
    global 計數
    計數 = 計數 + 1
    新顏色 = 顏色清單[計數 % len(顏色清單)]
    小貓.顏色(新顏色)
    小貓.說(f"我變成 {新顏色} 了！", 秒數=1)
    音效("勝利")

小貓.點擊時(換顏色)`,
    codeEn: `background("草原")
cat = sprite("貓", x=320, y=240, size=64)
text("Click the cat to change color!", x=320, y=60, size=20, color="#ff9800")

colors = ["red", "yellow", "green", "blue", "purple"]
count = 0

def change_color():
    global count
    count = count + 1
    new_color = colors[count % len(colors)]
    cat.set_color(new_color)
    cat.say(f"I am {new_color} now!", seconds=1)
    sound("勝利")

cat.on_click(change_color)`
  },
  {
    name: '🏃 02 吃金幣小冒險（基礎控制與加分）',
    desc: '💡 方向鍵自由移動，碰到金幣獲得加分並隨機跑到新位置！',
    nameEn: '🏃 02 Coin Collector Adventure',
    descEn: '💡 Move with arrow keys, touch coins to gain score and randomize position!',
    code: `背景("草原")
貓 = 角色("貓", x=100, y=200)
金幣 = 角色("金幣", x=500, y=200)

設定分數(0)
貓.使用方向鍵(速度=200)
貓.留在畫面內()

def 吃到金幣(目標):
    音效("金幣")
    加分(1)
    金幣.設定位置(隨機數(80, 560), 隨機數(80, 380))

貓.碰到時(金幣, 吃到金幣)`,
    codeEn: `background("草原")
cat = sprite("貓", x=100, y=200)
coin = sprite("金幣", x=500, y=200)

set_score(0)
cat.use_arrow_keys(speed=200)
cat.stay_on_screen()

def get_coin(target):
    sound("金幣")
    add_score(1)
    coin.set_position(random_number(80, 560), random_number(80, 380))

cat.on_collision(coin, get_coin)`
  },
  {
    name: '🦘 03 小狗障礙跳躍（跳躍與生命）',
    desc: '💡 石頭持續滾過來，按空白鍵讓小狗起跳躲避！',
    nameEn: '🦘 03 Doggy Jump & Dodge',
    descEn: '💡 Rock rolls continuously. Press Space to jump and dodge!',
    code: `背景("天空")
小狗 = 角色("狗", x=100, y=300)
石頭 = 角色("寶石", x=600, y=310)

設定分數(0)
設定生命(3)
石頭.持續往左(速度=120)

def 跳躍():
    小狗.跳(80)
    音效("跳躍")

def 撞到石頭(目標):
    音效("失敗")
    扣生命(1)
    石頭.設定位置(600, 310)

def 遊戲結束處理():
    遊戲結束("小心腳下！再試一次！", 成功=False)

小狗.碰到時(石頭, 撞到石頭)
按鍵按下時("空白", 跳躍)
生命歸零時(遊戲結束處理)`,
    codeEn: `background("天空")
dog = sprite("狗", x=100, y=300)
rock = sprite("寶石", x=600, y=310)

set_score(0)
set_lives(3)
rock.keep_moving_left(speed=120)

def do_jump():
    dog.jump(80)
    sound("跳躍")

def hit_rock(target):
    sound("失敗")
    lose_life(1)
    rock.set_position(600, 310)

def on_die():
    game_over("Watch your step! Try again!", success=False)

dog.on_collision(rock, hit_rock)
on_key_press("space", do_jump)
on_zero_lives(on_die)`
  },
  {
    name: '👻 04 抓幽靈大作戰（反彈與限時）',
    desc: '💡 幽靈在畫面中四處彈跳，在 15 秒倒數結束前盡可能點擊抓幽靈！',
    nameEn: '👻 04 Ghost Buster (Bouncing Timer)',
    descEn: '💡 Ghosts bounce on borders. Click to catch them before 15 seconds run out!',
    code: `背景("夜晚")
幽靈1 = 角色("幽靈", x=200, y=150)
幽靈2 = 角色("幽靈", x=450, y=300)

設定分數(0)
開始倒數(15)

幽靈1.持續往左(速度=90)
幽靈1.碰到邊緣就反彈()
幽靈2.持續往上(速度=110)
幽靈2.碰到邊緣就反彈()

def 抓到幽靈1():
    音效("勝利")
    加分(1)
    幽靈1.設定位置(隨機數(100, 500), 隨機數(80, 350))

def 抓到幽靈2():
    音效("勝利")
    加分(1)
    幽靈2.設定位置(隨機數(100, 500), 隨機數(80, 350))

def 時間到():
    遊戲結束(f"時間到！你抓到了 {目前分數()} 隻幽靈！", 成功=True)

幽靈1.點擊時(抓到幽靈1)
幽靈2.點擊時(抓到幽靈2)
倒數結束時(時間到)`,
    codeEn: `background("夜晚")
ghost1 = sprite("幽靈", x=200, y=150)
ghost2 = sprite("幽靈", x=450, y=300)

set_score(0)
start_timer(15)

ghost1.keep_moving_left(speed=90)
ghost1.bounce_on_edge()
ghost2.keep_moving_up(speed=110)
ghost2.bounce_on_edge()

def catch1():
    sound("勝利")
    add_score(1)
    ghost1.set_position(random_number(100, 500), random_number(80, 350))

def catch2():
    sound("勝利")
    add_score(1)
    ghost2.set_position(random_number(100, 500), random_number(80, 350))

def on_timeout():
    game_over(f"Time up! Caught {get_score()} ghosts!", success=True)

ghost1.on_click(catch1)
ghost2.on_click(catch2)
on_timer_end(on_timeout)`
  },
  {
    name: '🏎️ 05 賽車高速狂飆（四向閃避）',
    desc: '💡 方向鍵控制賽車在跑道上下左右穿梭，閃避迎面而來的兩組路障！',
    nameEn: '🏎️ 05 Highway Racer (4-Way Dodge)',
    descEn: '💡 Control racer with arrow keys, dodging incoming obstacles across the lanes!',
    code: `背景("沙漠")
賽車 = 角色("恐龍", x=100, y=240)
障礙1 = 角色("寶石", x=600, y=140)
障礙2 = 角色("寶石", x=600, y=340)

設定分數(0)
設定生命(3)
賽車.使用方向鍵(速度=220)
賽車.留在畫面內()

障礙1.持續往左(速度=140)
障礙2.持續往左(速度=180)

def 撞到障礙1(目標):
    音效("失敗")
    扣生命(1)
    障礙1.設定位置(600, 隨機數(80, 200))

def 撞到障礙2(目標):
    音效("失敗")
    扣生命(1)
    障礙2.設定位置(600, 隨機數(240, 400))

def 沒生命():
    遊戲結束("車輛受損過重，遊戲結束！", 成功=False)

賽車.碰到時(障礙1, 撞到障礙1)
賽車.碰到時(障礙2, 撞到障礙2)
生命歸零時(沒生命)`,
    codeEn: `background("沙漠")
racer = sprite("恐龍", x=100, y=240)
obs1 = sprite("寶石", x=600, y=140)
obs2 = sprite("寶石", x=600, y=340)

set_score(0)
set_lives(3)
racer.use_arrow_keys(speed=220)
racer.stay_on_screen()

obs1.keep_moving_left(speed=140)
obs2.keep_moving_left(speed=180)

def hit_obs1(target):
    sound("失敗")
    lose_life(1)
    obs1.set_position(600, random_number(80, 200))

def hit_obs2(target):
    sound("失敗")
    lose_life(1)
    obs2.set_position(600, random_number(240, 400))

def on_die():
    game_over("Vehicle wrecked! Game Over!", success=False)

racer.on_collision(obs1, hit_obs1)
racer.on_collision(obs2, hit_obs2)
on_zero_lives(on_die)`
  },
  {
    name: '🍎 06 接蘋果大挑戰（重力墜落）',
    desc: '💡 蘋果從天而降，使用 A/D 鍵左右移動籃子接住掉落的水果！',
    nameEn: '🍎 06 Apple Catcher Challenge',
    descEn: '💡 Apples fall from sky. Move basket left/right with A/D keys to catch them!',
    code: `背景("草原")
籃子 = 角色("貓", x=320, y=380)
蘋果 = 角色("愛心", x=320, y=50)

設定分數(0)
開始倒數(20)
籃子.使用按鍵("a", "d", "w", "s", 速度=250)
籃子.留在畫面內()
蘋果.持續往下(速度=130)

def 接到蘋果(目標):
    音效("金幣")
    加分(1)
    籃子.說("接到囉！", 秒數=1)
    蘋果.設定位置(隨機數(60, 580), 30)

def 結算():
    遊戲結束(f"比賽結束！總共接到了 {目前分數()} 顆！", 成功=True)

籃子.碰到時(蘋果, 接到蘋果)
倒數結束時(結算)`,
    codeEn: `background("草原")
basket = sprite("貓", x=320, y=380)
apple = sprite("愛心", x=320, y=50)

set_score(0)
start_timer(20)
basket.use_keys("a", "d", "w", "s", speed=250)
basket.stay_on_screen()
apple.keep_moving_down(speed=130)

def catch_apple(target):
    sound("金幣")
    add_score(1)
    basket.say("Caught it!", seconds=1)
    apple.set_position(random_number(60, 580), 30)

def on_end():
    game_over(f"Game finished! Caught {get_score()} apples!", success=True)

basket.on_collision(apple, catch_apple)
on_timer_end(on_end)`
  },
  {
    name: '🏓 07 彈力乒乓球（擋板防禦）',
    desc: '💡 球在四壁彈跳，控制球拍上下移動攔截彈射過來的球球！',
    nameEn: '🏓 07 Pong Deflector Defense',
    descEn: '💡 Ball bounces off borders. Control paddle up & down to block and deflect!',
    code: `背景("夜晚")
球拍 = 角色("恐龍", x=60, y=240)
彈力球 = 角色("星星", x=320, y=240)

設定分數(0)
設定生命(3)
球拍.使用方向鍵(速度=220)
球拍.留在畫面內()

彈力球.持續往左(速度=150)
彈力球.碰到邊緣就反彈()

def 擋到球(目標):
    音效("跳躍")
    加分(1)
    彈力球.持續往右(速度=隨機數(150, 220))

def 漏球(目標):
    音效("失敗")
    扣生命(1)
    彈力球.設定位置(320, 240)
    彈力球.持續往右(速度=150)

def 沒命了():
    遊戲結束(f"挑戰結束，最終得分：{目前分數()}", 成功=False)

球拍.碰到時(彈力球, 擋到球)
生命歸零時(沒命了)`,
    codeEn: `background("夜晚")
paddle = sprite("恐龍", x=60, y=240)
ball = sprite("星星", x=320, y=240)

set_score(0)
set_lives(3)
paddle.use_arrow_keys(speed=220)
paddle.stay_on_screen()

ball.keep_moving_left(speed=150)
ball.bounce_on_edge()

def block_ball(target):
    sound("跳躍")
    add_score(1)
    ball.keep_moving_right(speed=random_number(150, 220))

def on_die():
    game_over(f"Challenge over! Final Score: {get_score()}", success=False)

paddle.on_collision(ball, block_ball)
on_zero_lives(on_die)`
  },
  {
    name: '🦖 08 恐龍跑酷冒險（多障礙跳躍）',
    desc: '💡 同時閃避地面的滾動石頭與空中的飛鳥，考驗反應速度！',
    nameEn: '🦖 08 Dino Runner (Multi-Obstacle)',
    descEn: '💡 Jump over rolling rocks and duck under flying birds simultaneously!',
    code: `背景("沙漠")
恐龍 = 角色("恐龍", x=120, y=320)
石頭 = 角色("寶石", x=580, y=330)
飛鳥 = 角色("鳥", x=580, y=200)

設定分數(0)
設定生命(3)
石頭.持續往左(速度=130)
飛鳥.持續往左(速度=160)

def 跳躍():
    恐龍.跳(80)
    音效("跳躍")

def 撞到(目標):
    音效("失敗")
    扣生命(1)
    恐龍.說("好痛！", 秒數=1)
    目標.設定位置(600, 隨機數(180, 340))

def 沒生命():
    遊戲結束("跑酷結束！再接再厲！", 成功=False)

按鍵按下時("空白", 跳躍)
恐龍.碰到時(石頭, 撞到)
恐龍.碰到時(飛鳥, 撞到)
生命歸零時(沒生命)`,
    codeEn: `background("沙漠")
dino = sprite("恐龍", x=120, y=320)
rock = sprite("寶石", x=580, y=330)
bird = sprite("鳥", x=580, y=200)

set_score(0)
set_lives(3)
rock.keep_moving_left(speed=130)
bird.keep_moving_left(speed=160)

def jump():
    dino.jump(80)
    sound("跳躍")

def on_hit(target):
    sound("失敗")
    lose_life(1)
    dino.say("Ouch!", seconds=1)
    target.set_position(600, random_number(180, 340))

def on_die():
    game_over("Run ended! Try again!", success=False)

on_key_press("space", jump)
dino.on_collision(rock, on_hit)
dino.on_collision(bird, on_hit)
on_zero_lives(on_die)`
  },
  {
    name: '💎 09 迷宮尋寶遊戲（多寶藏收集與傳送門）',
    desc: '💡 收集地圖上所有寶藏，湊齊 3 分才能開啟傳送門過關！',
    nameEn: '💎 09 Maze Treasure Quest',
    descEn: '💡 Collect all 3 treasures on map to unlock the portal and win!',
    code: `背景("草原")
玩家 = 角色("貓", x=80, y=80)
寶物1 = 角色("金幣", x=500, y=100)
寶物2 = 角色("星星", x=120, y=360)
寶物3 = 角色("愛心", x=520, y=360)
傳送門 = 角色("幽靈", x=320, y=220)

設定分數(0)
玩家.使用方向鍵(速度=180)
玩家.留在畫面內()

def 收集(目標):
    音效("金幣")
    加分(1)
    目標.刪除()
    if 目前分數() == 3:
        玩家.說("全部收集齊了！快去傳送門！", 秒數=2)

def 進入傳送門(目標):
    if 目前分數() >= 3:
        音效("勝利")
        遊戲結束("恭喜過關！成功尋獲所有寶藏！", 成功=True)
    else:
        玩家.說("還沒收集齊 3 個寶物喔！", 秒數=1)

玩家.碰到時(寶物1, 收集)
玩家.碰到時(寶物2, 收集)
玩家.碰到時(寶物3, 收集)
玩家.碰到時(傳送門, 進入傳送門)`,
    codeEn: `background("草原")
player = sprite("貓", x=80, y=80)
gem1 = sprite("金幣", x=500, y=100)
gem2 = sprite("星星", x=120, y=360)
gem3 = sprite("愛心", x=520, y=360)
portal = sprite("幽靈", x=320, y=220)

set_score(0)
player.use_arrow_keys(speed=180)
player.stay_on_screen()

def collect(target):
    sound("金幣")
    add_score(1)
    target.delete()
    if get_score() == 3:
        player.say("All treasures collected! Head to portal!", seconds=2)

def enter_portal(target):
    if get_score() >= 3:
        sound("勝利")
        game_over("Victory! All treasures secured!", success=True)
    else:
        player.say("Collect 3 treasures first!", seconds=1)

player.on_collision(gem1, collect)
player.on_collision(gem2, collect)
player.on_collision(gem3, collect)
player.on_collision(portal, enter_portal)`
  },
  {
    name: '🏹 10 神射手打靶挑戰（點擊發射與動態目標）',
    desc: '💡 按按鈕或空白鍵發射飛箭，擊中上下巡邏的靶子賺取高分！',
    nameEn: '🏹 10 Archer Target Practice',
    descEn: '💡 Press button or Space to shoot arrows at patrolling targets!',
    code: `背景("天空")
靶子1 = 角色("星星", x=520, y=120)
靶子2 = 角色("星星", x=520, y=320)
弓箭手 = 角色("恐龍", x=100, y=220)
發射鈕 = 按鈕("🏹 發射！", x=80, y=380, 寬度=140, 高度=46)

設定分數(0)
開始倒數(20)

靶子1.持續往下(速度=100)
靶子1.碰到邊緣就反彈()
靶子2.持續往上(速度=120)
靶子2.碰到邊緣就反彈()

def 射擊():
    箭 = 角色("寶石", x=120, y=220, 大小=24)
    音效("跳躍")
    箭.往右(420)
    箭.碰到就刪除(靶子1)
    箭.碰到就刪除(靶子2)

def 時間到():
    遊戲結束(f"射擊結束！總共命中得分：{目前分數()}", 成功=True)

發射鈕.點擊時(射擊)
按鍵按下時("空白", 射擊)
倒數結束時(時間到)`,
    codeEn: `background("天空")
target1 = sprite("星星", x=520, y=120)
target2 = sprite("星星", x=520, y=320)
archer = sprite("恐龍", x=100, y=220)
shoot_btn = button("🏹 Shoot!", x=80, y=380, width=140, height=46)

set_score(0)
start_timer(20)

target1.keep_moving_down(speed=100)
target1.bounce_on_edge()
target2.keep_moving_up(speed=120)
target2.bounce_on_edge()

def shoot():
    arrow = sprite("寶石", x=120, y=220, size=24)
    sound("跳躍")
    arrow.move_right(420)
    arrow.delete_on_collision(target1)
    arrow.delete_on_collision(target2)

def on_timeout():
    game_over(f"Practice over! Hits score: {get_score()}", success=True)

shoot_btn.on_click(shoot)
on_key_press("space", shoot)
on_timer_end(on_timeout)`
  },
  {
    name: '🧱 11 遊戲設定與 UI 面板（全套介面元件庫）',
    desc: '💡 包含面板、滑桿、勾選框、選項按鈕、清單與提示框的完整 UI 交互示範！',
    nameEn: '🧱 11 Game Settings & UI Suite',
    descEn: '💡 Complete UI demonstration: Panel, Slider, Checkbox, Option Buttons, List, Toast!',
    code: `背景("夜晚")
設定板 = 面板("遊戲設定", x=110, y=20, 寬度=510, 高度=440)
標誌 = 圖片("貓", x=25, y=35, 寬度=80, 高度=80)
說明 = 對話框("選好設定，再開始冒險！", x=150, y=40, 寬度=400, 高度=80)

音效開關 = 勾選框("開啟音效", x=150, y=140, 寬度=180, 高度=42)
音量滑桿 = 滑桿("音量", x=350, y=130, 寬度=220, 高度=52)
血量條 = 進度條("預覽", x=150, y=205, 寬度=220, 高度=42)
難度選項 = 選項按鈕("簡單 / 普通 / 困難", x=150, y=270, 寬度=420, 高度=52)
角色清單 = 清單("貓 / 狗 / 兔子", x=150, y=345, 寬度=200, 高度=48)
開始按鈕 = 按鈕("開始遊戲", x=390, y=340, 寬度=180, 高度=56)
提示 = 提示框("調整設定後按開始", x=210, y=410, 寬度=300, 高度=46)

def 按下開始():
    角色名 = 角色清單.取得選項()
    難度 = 難度選項.取得選項()
    音量 = 音量滑桿.取得數值()
    提示.設定內容(f"{角色名}・{難度} (音量:{音量})")
    if 音效開關.是否勾選():
        音效("金幣")

開始按鈕.點擊時(按下開始)`,
    codeEn: `background("夜晚")
settings = panel("Game Settings", x=110, y=20, width=510, height=440)
logo = image("貓", x=25, y=35, width=80, height=80)
msg = dialog("Choose settings and start!", x=150, y=40, width=400, height=80)

sound_opt = checkbox("Sound", x=150, y=140, width=180, height=42)
vol_slider = slider("Volume", x=350, y=130, width=220, height=52)
hp_preview = progress_bar("Preview", x=150, y=205, width=220, height=42)
diff_opt = option_buttons("Easy / Normal / Hard", x=150, y=270, width=420, height=52)
char_list = list_box("Cat / Dog / Rabbit", x=150, y=345, width=200, height=48)
start_btn = button("Start Game", x=390, y=340, width=180, height=56)
toast_hint = toast("Adjust and click Start", x=210, y=410, width=300, height=46)

def on_start():
    cname = char_list.get_selected()
    diff = diff_opt.get_selected()
    vol = vol_slider.get_value()
    toast_hint.set_text(f"{cname} · {diff} (Vol:{vol})")
    if sound_opt.is_checked():
        sound("金幣")

start_btn.on_click(on_start)`
  },
  {
    name: '🚀 12 太空巡航（即時引擎更新模型）',
    desc: '💡 進階：使用 def 開始() 初始化與 def 更新(秒差) 達成流暢的太空隕石躲避！',
    nameEn: '🚀 12 Space Odyssey (Engine Loop)',
    descEn: '💡 Advanced: Real-time update(dt) lifecycle loop with smooth meteor scrolling!',
    code: `背景("夜晚")

def 開始():
    global 飛船, 隕石1, 隕石2
    飛船 = 角色("貓", x=100, y=240)
    隕石1 = 角色("寶石", x=600, y=160)
    隕石2 = 角色("星星", x=600, y=320)
    設定分數(0)
    設定生命(3)

def 更新(秒差):
    # 隕石每秒向左平移，越界後重置
    隕石1.設定位置(隕石1.取得X() - 140 * 秒差, 隕石1.取得Y())
    if 隕石1.取得X() < -20:
        隕石1.設定位置(620, 隨機數(60, 220))
        加分(1)

    隕石2.設定位置(隕石2.取得X() - 180 * 秒差, 隕石2.取得Y())
    if 隕石2.取得X() < -20:
        隕石2.設定位置(620, 隨機數(240, 400))
        加分(1)

    # 即時上下方向鍵控制
    if 按著("↑"):
        飛船.設定位置(飛船.取得X(), 飛船.取得Y() - 200 * 秒差)
    if 按著("↓"):
        飛船.設定位置(飛船.取得X(), 飛船.取得Y() + 200 * 秒差)

    if 飛船.碰到(隕石1) or 飛船.碰到(隕石2):
        音效("失敗")
        扣生命(1)
        飛船.設定位置(100, 240)
        if 目前生命() <= 0:
            遊戲結束(f"任務結束！最終得分：{目前分數()}", 成功=False)`,
    codeEn: `background("夜晚")

def start():
    global ship, meteor1, meteor2
    ship = sprite("貓", x=100, y=240)
    meteor1 = sprite("寶石", x=600, y=160)
    meteor2 = sprite("星星", x=600, y=320)
    set_score(0)
    set_lives(3)

def update(dt):
    meteor1.set_position(meteor1.get_x() - 140 * dt, meteor1.get_y())
    if meteor1.get_x() < -20:
        meteor1.set_position(620, random_number(60, 220))
        add_score(1)

    meteor2.set_position(meteor2.get_x() - 180 * dt, meteor2.get_y())
    if meteor2.get_x() < -20:
        meteor2.set_position(620, random_number(240, 400))
        add_score(1)

    if key_down("up"):
        ship.set_position(ship.get_x(), ship.get_y() - 200 * dt)
    if key_down("down"):
        ship.set_position(ship.get_x(), ship.get_y() + 200 * dt)

    if ship.collides(meteor1) or ship.collides(meteor2):
        sound("失敗")
        lose_life(1)
        ship.set_position(100, 240)
        if get_lives() <= 0:
            game_over(f"Mission over! Final Score: {get_score()}", success=False)`
  }
]

// 指令表：依功能分類與難度分級（入門初階 / 進階語法）
const TUTORIAL_COMMANDS = [
  // ── 🎬 依序動作（動畫佇列 — 會一行一行依序排隊播放）────────
  { isCategory: true, tier: 'basic', zh: '🎬 依序動作（動畫佇列 — 一行一行排隊播放）', en: '🎬 Sequential Actions (Queued Animations)' },
  ['往右 / 往左 / 往上 / 往下', 'move_right / move_left / move_up / move_down', '讓角色平滑移動指定距離（排隊播放）', '貓.往右(100)', 'cat.move_right(100)'],
  ['等待(0.5)', 'wait(0.5)', '在動作佇列中原地等待指定秒數', '貓.往右(100)\n等待(0.5)\n貓.往下(100)', 'cat.move_right(100)\nwait(0.5)\ncat.move_down(100)'],

  // ── 🎮 玩家控制與持續移動（立即生效、持續運作）────────
  { isCategory: true, tier: 'basic', zh: '🎮 玩家控制與持續移動（立即生效、持續運作）', en: '🎮 Player Controls & Continuous Movement' },
  ['使用方向鍵(速度=180)', 'use_arrow_keys(speed=180)', '一行啟用方向鍵連續控制，不需要 def 更新()', '貓.使用方向鍵(速度=180)', 'cat.use_arrow_keys(speed=180)'],
  ['使用按鍵("a", "d", "w", "s", 速度=180)', 'use_keys("a", "d", "w", "s", speed=180)', '自訂左、右、上、下四個控制鍵', '貓.使用按鍵("a", "d", "w", "s", speed=180)', 'cat.use_keys("a", "d", "w", "s", speed=180)'],
  ['持續往右 / 持續往左 / 持續往上 / 持續往下', 'keep_moving_right / keep_moving_left / keep_moving_up / keep_moving_down', '讓角色沿一個方向持續自行移動', '雲.持續往左(速度=50)', 'cloud.keep_moving_left(speed=50)'],
  ['停止移動()', 'stop_moving()', '停止角色的自主持續移動', '雲.停止移動()', 'cloud.stop_moving()'],
  ['跳(高度)', 'jump(height)', '讓角色跳躍（有防連跳與重力時間換算）', '貓.跳(80)', 'cat.jump(80)'],
  ['留在畫面內()', 'stay_on_screen()', '阻止角色離開遊戲畫面', '貓.留在畫面內()', 'cat.stay_on_screen()'],
  ['碰到邊緣就反彈()', 'bounce_on_edge()', '自主移動或鍵盤控制撞牆時反向彈開', '球.碰到邊緣就反彈()', 'ball.bounce_on_edge()'],

  // ── 🏆 遊戲狀態（Canvas HUD 自動顯示）────────
  { isCategory: true, tier: 'basic', zh: '🏆 遊戲狀態（Canvas HUD 自動顯示）', en: '🏆 Game State (Auto Canvas HUD)' },
  ['設定分數(0) / 加分(1) / 目前分數()', 'set_score(0) / add_score(1) / get_score()', '設定、增加或取得遊戲分數，自動顯示在畫布左上角', '加分(10)', 'add_score(10)'],
  ['設定生命(3) / 扣生命(1) / 目前生命()', 'set_lives(3) / lose_life(1) / get_lives()', '設定、扣除或取得生命，歸零時自動結束', '扣生命(1)', 'lose_life(1)'],
  ['開始倒數(30)', 'start_timer(30)', '啟動遊戲全域倒數秒數，歸零時結束', '開始倒數(60)', 'start_timer(60)'],
  ['遊戲結束("過關！", 成功=True)', 'game_over("You win!", success=True)', '結束遊戲並顯示結算卡片與重新開始按鈕', '遊戲結束("獲得勝利！")', 'game_over("Victory!")'],

  // ── 🎭 角色外觀、對話與位置────────
  { isCategory: true, tier: 'basic', zh: '🎭 角色外觀、對話與位置', en: '🎭 Sprite Appearance, Speech & Position' },
  ['說("你好！", 秒數=2) / 停止說話()', 'say("Hello!", seconds=2) / stop_saying()', '讓角色頭頂顯示對話氣泡，可設定秒數', '貓.說("抓到金幣了！", 秒數=2)', 'cat.say("Got coin!", seconds=2)'],
  ['設定位置(x, y)', 'set_position(x, y)', '直接設定角色、文字或 UI 的座標', '貓.設定位置(100, 200)', 'cat.set_position(100, 200)'],
  ['取得X() / 取得Y()', 'get_x() / get_y()', '取得角色現在的座標', 'x = 貓.取得X()', 'x = cat.get_x()'],
  ['設定大小(寬, 高)', 'set_size(width, height)', '設定文字大小或 UI 寬高', '按鈕元件.設定大小(200, 60)', 'start.set_size(200, 60)'],
  ['顏色("紅色")', 'set_color("red")', '改變角色、文字或 UI 顏色', '貓.顏色("#ef5350")', 'cat.set_color("#ef5350")'],
  ['隱藏() / 出現()', 'hide() / show()', '隱藏或顯示角色、文字、UI', '金幣.隱藏()', 'coin.hide()'],
  ['刪除()', 'delete()', '刪除角色、文字或 UI', '金幣.刪除()', 'coin.delete()'],
  ['被點擊()', 'clicked()', '完成一次點擊後回傳一次 True（讀取後清除）', '開始鈕.被點擊()', 'start.clicked()'],

  // ── ⚔️ 碰撞偵測與規則────────
  { isCategory: true, tier: 'basic', zh: '⚔️ 碰撞偵測與規則', en: '⚔️ Collision & Rules' },
  ['碰到(其他)', 'collides(other)', '檢查角色碰撞，固定回傳 True／False', '貓.碰到(金幣)', 'cat.collides(coin)'],
  ['碰到哪一個("名字")', 'collided_with("name")', '取得第一個碰到的同名角色（方便多金幣獨立刪除）', '目標 = 貓.碰到哪一個("金幣")', 'target = cat.collided_with("coin")'],
  ['碰到就刪除(其他)', 'delete_on_collision(other)', '持續檢查碰撞並自動刪除目標，不需要 def 更新()', '貓.碰到就刪除(金幣)', 'cat.delete_on_collision(coin)'],

  // ── 🧱 場景與 UI 元件建立────────
  { isCategory: true, tier: 'basic', zh: '🧱 場景與 UI 元件建立', en: '🧱 Scene & UI Creation' },
  ['背景("草原")', 'background("草原")', '換背景圖片或顏色', '背景("海洋")', 'background("海洋")'],
  ['角色("貓", x=100, y=100, 大小=32)', 'sprite("貓", x=100, y=100, size=32)', '放一個角色；命名參數說明每個數字的用途', '貓 = 角色("貓", x=100, y=100, 大小=32)', 'cat = sprite("貓", x=100, y=100, size=32)'],
  ['文字("你好！", x=320, y=60, 大小=24, 顏色="紅色")', 'text("Hello!", x=320, y=60, size=24, color="red")', '顯示文字，可指定位置、大小與顏色', '標題 = 文字("過關！")', 'title = text("You win!")'],
  ['輸入框("名字", x=220, y=180, 寬度=220, 高度=46)', 'input_box("Name", x=220, y=180, width=220, height=46)', '加入可打字輸入框', '名字框 = 輸入框("你的名字")', 'name_box = input_box("Your name")'],
  ['按鈕("開始", x=250, y=250, 寬度=180, 高度=56)', 'button("Start", x=250, y=250, width=180, height=56)', '加入可點擊按鈕', '開始鈕 = 按鈕("開始")', 'start = button("Start")'],
  ['圖片("貓", x=20, y=20, 寬度=96, 高度=96)', 'image("貓", x=20, y=20, width=96, height=96)', '顯示素材庫圖片', '標誌 = 圖片("星星")', 'logo = image("星星")'],
  ['面板("設定", x=120, y=20, 寬度=400, 高度=300)', 'panel("Settings", x=120, y=20, width=400, height=300)', '加入整理 UI 的底板', '設定板 = 面板("設定")', 'settings = panel("Settings")'],
  ['勾選框("音效", x=150, y=80, 寬度=180, 高度=42)', 'checkbox("Sound", x=150, y=80, width=180, height=42)', '加入可勾選開關', '音效選項 = 勾選框("音效")', 'sound_option = checkbox("Sound")'],
  ['滑桿("音量", x=150, y=130, 寬度=220, 高度=52)', 'slider("Volume", x=150, y=130, width=220, height=52)', '加入 0 到 100 的滑桿', '音量 = 滑桿("音量")', 'volume = slider("Volume")'],
  ['進度條("血量", x=150, y=190, 寬度=220, 高度=42)', 'progress_bar("Health", x=150, y=190, width=220, height=42)', '顯示血量、經驗或時間', '血量條 = 進度條("血量")', 'health = progress_bar("Health")'],
  ['對話框("你好！", x=160, y=240, 寬度=280, 高度=100)', 'dialog("Hello!", x=160, y=240, width=280, height=100)', '加入故事對話框', '對話 = 對話框("歡迎！")', 'message = dialog("Welcome!")'],
  ['選項按鈕("簡單 / 困難", x=130, y=350, 寬度=360, 高度=52)', 'option_buttons("Easy / Hard", x=130, y=350, width=360, height=52)', '加入一排選項按鈕', '難度 = 選項按鈕("簡單 / 困難")', 'difficulty = option_buttons("Easy / Hard")'],
  ['清單("貓 / 狗", x=150, y=410, 寬度=220, 高度=48)', 'list_box("Cat / Dog", x=150, y=410, width=220, height=48)', '加入輪流選擇的清單', '角色清單 = 清單("貓 / 狗")', 'characters = list_box("Cat / Dog")'],
  ['提示框("過關！", x=330, y=30, 寬度=240, 高度=56)', 'toast("You win!", x=330, y=30, width=240, height=56)', '顯示重要提示', '提示 = 提示框("獲得金幣！")', 'notice = toast("Coin!")'],

  // ── 🎛️ UI 讀寫方法────────
  { isCategory: true, tier: 'advanced', zh: '🎛️ UI 讀寫方法', en: '🎛️ UI Read & Write Methods' },
  ['取得內容() / 設定內容("新文字")', 'get_text() / set_text("New text")', '讀取或設定文字與 UI 輸入框內容', '名字 = 名字框.取得內容()', 'name = name_box.get_text()'],
  ['取得焦點()', 'focus()', '讓輸入框取得鍵盤打字焦點', '名字框.取得焦點()', 'name_box.focus()'],
  ['取得數值() / 設定數值(75)', 'get_value() / set_value(75)', '讀取或設定滑桿、進度條數值', '血量條.設定數值(75)', 'health.set_value(75)'],
  ['是否勾選() / 設定勾選(True)', 'is_checked() / set_checked(True)', '讀取或設定勾選框狀態', 'if 音效開關.是否勾選():', 'if sound_option.is_checked():'],
  ['取得選項()', 'get_selected()', '讀取選項按鈕或清單目前選取的項目', '難度 = 難度選項.取得選項()', 'level = difficulty.get_selected()'],

  // ── 🛠️ 基礎工具、聲音與計時────────
  { isCategory: true, tier: 'advanced', zh: '🛠️ 基礎工具、聲音與計時', en: '🛠️ Tools, Audio & Timers' },
  ['隨機數(1, 10)', 'random_number(1, 10)', '產生指定範圍內的整數隨機數（包含頭尾）', 'x = 隨機數(50, 550)', 'x = random_number(50, 550)'],
  ['音效("金幣")', 'sound("金幣")', '播放一次音效', '音效("跳躍")', 'sound("跳躍")'],
  ['音樂("遊樂園") / 停音樂()', 'music("遊樂園") / stop_music()', '播放或停止循環背景音樂', '音樂("快樂")', 'music("快樂")'],
  ['按著("→")', 'key_down("right")', '檢查鍵盤是否按住', 'if 按著("空白"): 貓.跳()', 'if key_down("space"): cat.jump()'],
  ['每隔(2, "提示")', 'every(2, "hint")', '每隔幾秒成立一次', 'if 每隔(2): 音效("點擊")', 'if every(2): sound("點擊")'],
  ['倒數("開始", 3)', 'countdown("start", 3)', '啟動有名字的倒數計時器', '倒數("關卡", 30)', 'countdown("level", 30)'],
  ['時間到("開始")', 'time_up("start")', '倒數結束時只成立一次', 'if 時間到("開始"): 文字("出發！")', 'if time_up("start"): text("Go!")'],
  ['剩餘時間("開始")', 'time_left("start")', '取得剩餘秒數', '秒數 = 剩餘時間("關卡")', 'seconds = time_left("level")'],

  // ── 🎯 事件與回呼函式（學會 def 後的事件綁定）────────
  { isCategory: true, tier: 'advanced', zh: '🎯 事件與回呼函式（學會 def 後的事件綁定）', en: '🎯 Event Callbacks (Event Binding)' },
  ['角色.碰到時(目標, 函式)', 'sprite.on_collision(target, callback)', '當角色剛碰到目標時觸發指定函式（分開再碰才重觸發）', '貓.碰到時(金幣, 得到金幣)', 'cat.on_collision(coin, get_coin)'],
  ['物件.點擊時(函式)', 'item.on_click(callback)', '當角色或 UI 元件被點擊時觸發指定函式', '開始鈕.點擊時(開始遊戲)', 'start_btn.on_click(start_game)'],
  ['按鍵按下時("空白", 函式)', 'on_key_press("space", callback)', '當玩家按下特定鍵的瞬間觸發指定函式', '按鍵按下時("空白", 角色跳躍)', 'on_key_press("space", sprite_jump)'],
  ['倒數結束時(函式)', 'on_timer_end(callback)', '全域倒數計時歸零時觸發指定函式', '倒數結束時(時間到處理)', 'on_timer_end(handle_timeout)'],
  ['生命歸零時(函式)', 'on_zero_lives(callback)', '生命扣至 0 時觸發指定函式', '生命歸零時(玩家戰敗)', 'on_zero_lives(player_died)'],

  // ── ⚡ 進階生命週期────────
  { isCategory: true, tier: 'advanced', zh: '⚡ 進階遊戲迴圈（生命週期）', en: '⚡ Advanced Game Lifecycle' },
  ['def 開始():', 'def start():', '遊戲啟動時由引擎呼叫一次的初始化函式', 'def 開始():\n    文字("遊戲開始！")', 'def start():\n    text("Game start!")'],
  ['def 更新(秒差):', 'def update(dt):', '遊戲引擎每一幀呼叫的即時更新生命週期', 'def 更新(秒差):\n    貓.往右(60 * 秒差)', 'def update(dt):\n    cat.move_right(60 * dt)'],
]

function openTutorial() {
  const overlay = document.createElement('div')
  overlay.className = 'modal-overlay'
  let currentTier = 'basic'
  const cmdRows = TUTORIAL_COMMANDS.map((item) => {
    if (item.isCategory) {
      currentTier = item.tier || 'basic'
      return `<tr class="tut-category-row" data-tier="${currentTier}"><th colspan="3" data-category-zh="${escapeHtml(item.zh)}" data-category-en="${escapeHtml(item.en)}">${escapeHtml(item.zh)}</th></tr>`
    }
    const [zh, en, what, zhExample, enExample] = item
    return `<tr data-tier="${currentTier}"><td><code data-command-zh="${escapeHtml(zh)}" data-command-en="${escapeHtml(en)}">${escapeHtml(zh)}</code></td><td>${escapeHtml(what)}</td><td><code data-example-zh="${escapeHtml(zhExample)}" data-example-en="${escapeHtml(enExample)}">${escapeHtml(zhExample)}</code></td></tr>`
  }).join('')
  
  const lessonOptions = TUTORIAL_LESSONS.map((l, i) => `<option value="${i}">${l.title}</option>`).join('')
  const egOptions = TUTORIAL_EXAMPLES.map((eg, i) => `<option value="${i}">${eg.name}</option>`).join('')

  overlay.innerHTML = `
    <div class="modal tut-modal">
      <h3>📖 教學與範例庫</h3>
      <div class="tut-tabs">
        <button class="tut-tab active" data-tab="start">① 怎麼玩</button>
        <button class="tut-tab" data-tab="lessons">② 漸進教學</button>
        <button class="tut-tab" data-tab="commands">③ 指令表</button>
        <button class="tut-tab" data-tab="keys">④ 鍵盤鍵位</button>
        <button class="tut-tab" data-tab="example">⑤ 範例遊戲</button>
        <button class="tut-tab" data-tab="upgrade">⑥ 升級指南</button>
      </div>
      <div class="tut-page" data-page="start">
        <h4>第一步：寫程式</h4>
        <p>在左邊寫字的地方寫程式，就像在寫故事一樣：<br>
        <code>背景("草原")</code> 是「換上草原的背景」、<code>角色("貓", x=100, y=100, 大小=32)</code> 是「把貓放在畫面上」。還沒執行時可以直接拖曳或縮放角色，程式碼會一起改變。</p>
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
      <div class="tut-page" data-page="lessons" hidden>
        <div class="tut-example-toolbar">
          <strong>選擇課程：</strong>
          <select id="tut-lesson-select" style="padding: 4px 8px; border-radius: 6px; border: 1px solid #ccc; font-size: 14px;">
            ${lessonOptions}
          </select>
          <div class="tut-language-switch tut-lesson-language" role="group" aria-label="課程語言">
            <button type="button" class="active" data-lesson-language="zh">中文</button>
            <button type="button" data-lesson-language="en">English</button>
          </div>
        </div>
        <p class="tut-tip" id="tut-lesson-desc">${TUTORIAL_LESSONS[0].desc}</p>
        <pre class="tut-code" id="tut-lesson-code">${escapeHtml(TUTORIAL_LESSONS[0].code)}</pre>
        <button class="tut-lesson-copy tut-copy">📋 複製課程程式碼到編輯器</button>
      </div>
      <div class="tut-page" data-page="commands" hidden>
        <div class="tut-command-toolbar" style="display: flex; gap: 10px; justify-content: space-between; align-items: center; flex-wrap: wrap;">
          <div class="tut-language-switch tut-filter-switch" role="group" aria-label="指令難度">
            <button type="button" class="active" data-command-filter="all">全部指令</button>
            <button type="button" data-command-filter="basic">🌟 入門初階</button>
            <button type="button" data-command-filter="advanced">⚡ 進階語法</button>
          </div>
          <div class="tut-language-switch" role="group" aria-label="指令語言">
            <button type="button" class="active" data-command-language="zh">中文</button>
            <button type="button" data-command-language="en">English</button>
          </div>
        </div>
        <table class="tut-table">
          <tr><th>指令</th><th>做什麼</th><th>例子</th></tr>
          ${cmdRows}
        </table>
        <p class="tut-tip">💡 <code>角色("貓", x=100, y=100, 大小=32)</code> 直接寫出每個數字的用途；也可以在場景裡拖曳與縮放。</p>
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
        <div class="tut-example-toolbar">
          <strong>挑選小遊戲：</strong>
          <select id="tut-eg-select" style="padding: 4px 8px; border-radius: 6px; border: 1px solid #ccc; font-size: 14px;">
            ${egOptions}
          </select>
          <div class="tut-language-switch tut-example-language" role="group" aria-label="範例語言">
            <button type="button" class="active" data-example-language="zh">中文</button>
            <button type="button" data-example-language="en">English</button>
          </div>
        </div>
        <p class="tut-tip" id="tut-eg-desc">${TUTORIAL_EXAMPLES[0].desc}</p>
        <pre class="tut-code" id="tut-eg-code">${escapeHtml(TUTORIAL_EXAMPLES[0].code)}</pre>
        <button class="tut-eg-copy tut-copy">📋 複製遊戲程式碼到編輯器</button>
      </div>
      <div class="tut-page" data-page="upgrade" hidden>
        <h4>🚀 GameBook v1.5 語法優化升級指南</h4>
        <p>為了讓程式碼更直觀、更好讀，GameBook v1.5 優化了部分指令寫法。舊版（v1.4）專案請參考以下對照表更新：</p>
        <table class="tut-table">
          <tr><th>功能類別</th><th>v1.4 舊寫法</th><th>v1.5 新寫法</th><th>優化理由</th></tr>
          <tr>
            <td><b>輸入框與文字</b></td>
            <td><code>元件.內容()</code><br><code>元件.內容("文字")</code></td>
            <td><code>元件.取得內容()</code><br><code>元件.設定內容("文字")</code></td>
            <td>拆分「取得」與「設定」，語意更清晰不混淆</td>
          </tr>
          <tr>
            <td><b>滑桿與數值</b></td>
            <td><code>元件.數值()</code><br><code>元件.數值(75)</code></td>
            <td><code>元件.取得數值()</code><br><code>元件.設定數值(75)</code></td>
            <td>拆分「取得」與「設定」讀寫方法</td>
          </tr>
          <tr>
            <td><b>位置座標</b></td>
            <td><code>物件.位置(x, y)</code></td>
            <td><code>物件.設定位置(x, y)</code></td>
            <td>動詞更具操作感與一致性</td>
          </tr>
          <tr>
            <td><b>選單選項</b></td>
            <td><code>元件.選擇()</code></td>
            <td><code>元件.取得選項()</code></td>
            <td>明確表示讀取目前選取的項目</td>
          </tr>
          <tr>
            <td><b>開關勾選</b></td>
            <td><code>元件.已勾選()</code></td>
            <td><code>元件.是否勾選()</code></td>
            <td>符合條件判斷句的問法（回傳 True/False）</td>
          </tr>
          <tr>
            <td><b>元件大小</b></td>
            <td><code>文字或UI.大小(...)</code></td>
            <td><code>文字或UI.設定大小(...)</code></td>
            <td>統一設定動詞</td>
          </tr>
          <tr>
            <td><b>物件刪除</b></td>
            <td><code>.移除()</code> / <code>.消滅()</code><br><code>刪除(金幣)</code></td>
            <td><code>金幣.刪除()</code></td>
            <td>統一為物件導向方法 <code>.刪除()</code></td>
          </tr>
          <tr>
            <td><b>英文點擊</b></td>
            <td><code>object.is_clicked()</code></td>
            <td><code>object.clicked()</code></td>
            <td>簡短直觀標準寫法</td>
          </tr>
          <tr>
            <td><b>方向鍵控制</b></td>
            <td>在 <code>def 更新():</code> 手動檢查</td>
            <td><code>角色.使用方向鍵(速度=200)</code></td>
            <td>一行內建流暢方向鍵移動與畫面邊界限制</td>
          </tr>
          <tr>
            <td><b>碰撞事件</b></td>
            <td>每幀 <code>if 貓.碰到(金幣):</code> 輪詢</td>
            <td><code>貓.碰到時(金幣, 吃到金幣)</code></td>
            <td>事件回呼，剛碰到時單次觸發，不需寫死每幀輪詢</td>
          </tr>
        </table>
        <p class="tut-tip">💡 提示：如果執行舊版專案時遇到提示，編輯器會自動指出哪一行需要更新為新語法喔！</p>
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

  overlay.querySelectorAll('[data-command-language]').forEach((button) => {
    button.addEventListener('click', () => {
      const language = button.dataset.commandLanguage
      overlay.querySelectorAll('[data-command-language]').forEach((item) => item.classList.toggle('active', item === button))
      overlay.querySelectorAll('[data-category-zh]').forEach((th) => { th.textContent = th.dataset[`category${language === 'zh' ? 'Zh' : 'En'}`] })
      overlay.querySelectorAll('[data-command-zh]').forEach((code) => { code.textContent = code.dataset[`command${language === 'zh' ? 'Zh' : 'En'}`] })
      overlay.querySelectorAll('[data-example-zh]').forEach((code) => { code.textContent = code.dataset[`example${language === 'zh' ? 'Zh' : 'En'}`] })
    })
  })

  // 指令難度分類切換（全部 / 入門初階 / 進階語法）
  overlay.querySelectorAll('[data-command-filter]').forEach((button) => {
    button.addEventListener('click', () => {
      const filter = button.dataset.commandFilter
      overlay.querySelectorAll('[data-command-filter]').forEach((item) => item.classList.toggle('active', item === button))
      overlay.querySelectorAll('.tut-table tr[data-tier]').forEach((tr) => {
        tr.hidden = filter !== 'all' && tr.dataset.tier !== filter
      })
    })
  })

  // 漸進教學課程切換邏輯
  const lessonSel = overlay.querySelector('#tut-lesson-select')
  const lessonDescEl = overlay.querySelector('#tut-lesson-desc')
  const lessonCodeEl = overlay.querySelector('#tut-lesson-code')
  let lessonLanguage = 'zh'
  const renderLesson = () => {
    const l = TUTORIAL_LESSONS[lessonSel.value]
    lessonDescEl.textContent = lessonLanguage === 'en' ? l.descEn : l.desc
    lessonCodeEl.textContent = lessonLanguage === 'en' ? l.codeEn : l.code
    ;[...lessonSel.options].forEach((option, index) => {
      const item = TUTORIAL_LESSONS[index]
      option.textContent = lessonLanguage === 'en' ? item.titleEn : item.title
    })
  }
  lessonSel.addEventListener('change', () => {
    renderLesson()
  })
  overlay.querySelectorAll('[data-lesson-language]').forEach((button) => {
    button.addEventListener('click', () => {
      lessonLanguage = button.dataset.lessonLanguage
      overlay.querySelectorAll('[data-lesson-language]').forEach((item) => item.classList.toggle('active', item === button))
      renderLesson()
    })
  })
  overlay.querySelector('.tut-lesson-copy').addEventListener('click', () => {
    const l = TUTORIAL_LESSONS[lessonSel.value]
    const code = lessonLanguage === 'en' ? l.codeEn : l.code
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: code } })
    showMessage('📋 課程範例已貼進編輯器，按 ▶ 執行！')
    overlay.remove()
  })

  // 範例遊戲切換邏輯
  const egSel = overlay.querySelector('#tut-eg-select')
  const egDescEl = overlay.querySelector('#tut-eg-desc')
  const egCodeEl = overlay.querySelector('#tut-eg-code')
  let exampleLanguage = 'zh'
  const renderExample = () => {
    const eg = TUTORIAL_EXAMPLES[egSel.value]
    egDescEl.textContent = exampleLanguage === 'en' ? eg.descEn : eg.desc
    egCodeEl.textContent = exampleLanguage === 'en' ? eg.codeEn : eg.code
    ;[...egSel.options].forEach((option, index) => {
      const item = TUTORIAL_EXAMPLES[index]
      option.textContent = exampleLanguage === 'en' ? item.nameEn : item.name
    })
  }
  egSel.addEventListener('change', () => {
    renderExample()
  })
  overlay.querySelectorAll('[data-example-language]').forEach((button) => {
    button.addEventListener('click', () => {
      exampleLanguage = button.dataset.exampleLanguage
      overlay.querySelectorAll('[data-example-language]').forEach((item) => item.classList.toggle('active', item === button))
      renderExample()
    })
  })
  overlay.querySelector('.tut-eg-copy').addEventListener('click', () => {
    const eg = TUTORIAL_EXAMPLES[egSel.value]
    const exampleCode = exampleLanguage === 'en' ? eg.codeEn : eg.code
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: exampleCode } })
    showMessage('📋 小遊戲已貼進編輯器，按 ▶ 執行！')
    overlay.remove()
  })

  overlay.querySelector('.pe-close').addEventListener('click', () => overlay.remove())
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove()
  })
  document.body.appendChild(overlay)
}
