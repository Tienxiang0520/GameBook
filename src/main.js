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
        <span class="version-badge">v1.4 最新版</span>
      </div>
      <div class="changelog-body">
        <h4 style="margin: 0 0 10px 0; color: #4caf50; border-bottom: 2px solid #e8f5e9; padding-bottom: 6px; font-size: 15px;">⏱️ v1.4 時間與互動</h4>
        <div class="changelog-item">
          <div class="title">🔁 每隔幾秒做一次</div>
          <div class="desc"><code>每隔(2)</code> 只在時間到的那一幀成立，適合定時產生角色、播音效或顯示提示；遊戲暫停時，計時也會一起暫停。</div>
        </div>
        <div class="changelog-item">
          <div class="title">⏳ 倒數計時器</div>
          <div class="desc">新增 <code>倒數()</code>、<code>時間到()</code> 與 <code>剩餘時間()</code>，可以製作起跑倒數與限時挑戰。</div>
        </div>
        <div class="changelog-item">
          <div class="title">👆 點擊角色互動</div>
          <div class="desc">使用 <code>角色.被點擊()</code> 製作打地鼠、點金幣和寵物互動，也支援手機觸控。</div>
        </div>
        <div class="changelog-item">
          <div class="title">📄 Scene 右鍵複製</div>
          <div class="desc">複製角色會自動產生新變數名稱並錯開位置，大小與顏色設定也會一起保留。</div>
        </div>
        <div class="changelog-item">
          <div class="title">✏️ Scene 文字編輯</div>
          <div class="desc">頂層 <code>文字()</code> 不必執行就會顯示，也能直接拖曳、放大及右鍵改色；指定變數後可用 <code>.設定內容()</code> 原地更新倒數或分數。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🧱 完整 UI 元件</div>
          <div class="desc">新增文字、輸入框、按鈕、圖片、面板、勾選框、滑桿、進度條、對話框、選項按鈕、清單與提示框；可在 Scene 拖曳、縮放、調色、刪除並同步程式碼。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🔎 點場景定位程式碼</div>
          <div class="desc">點擊 Scene 裡的角色、文字或 UI，編輯器會自動捲到建立行並顯示底色；有 <code>.顏色()</code> 的物件會一起標示顏色行。</div>
        </div>
        <div class="changelog-item">
          <div class="title">📁 素材自動分類與大型音樂</div>
          <div class="desc">上傳圖片或音訊後會自動建議角色、背景、UI 圖片、音效或音樂，分類可隨時修改；自訂素材改用 IndexedDB 保存，可容納比舊版更大的音樂檔。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🌐 完整中英文指令</div>
          <div class="desc">教學指令表與 6 個範例皆可切換中文／English；<code>background()</code>、<code>sprite()</code>、<code>text()</code>、<code>def update()</code> 等英文指令可直接執行，也支援 Scene 即時預覽與回寫。</div>
        </div>
        <div class="changelog-item">
          <div class="title">📜 長程式編輯改善</div>
          <div class="desc">修正程式超過 38 行後無法用滾輪瀏覽的問題；教學視窗加寬，完整指令與範例更容易閱讀。</div>
        </div>

        <h4 style="margin: 24px 0 10px 0; color: #757575; border-bottom: 2px solid #f5f5f5; padding-bottom: 6px; font-size: 14px;">🎬 v1.3 更新回顧</h4>
        <div class="changelog-item">
          <div class="title">👀 寫程式立即看到場景</div>
          <div class="desc">頂層的 <code>背景()</code> 與 <code>角色()</code> 不必按執行就會顯示；按執行進入 Game，停止後自動回到 Scene。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🖱️ 拖曳與縮放雙向同步</div>
          <div class="desc">直接拖動角色改位置，或拖右下角控制點改大小，程式碼中的 x、y、大小會跟著更新。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🧩 點素材直接放進場景</div>
          <div class="desc">點幾次角色素材就新增幾個實例，並自動建立不重複的變數名稱；點背景素材則直接更新場景與程式碼。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🗑️ 場景右鍵刪除</div>
          <div class="desc">在 Scene 對角色按右鍵，可刪除指定實例並同步移除對應的程式碼行；Game 執行期間不會啟用。</div>
        </div>
        <div class="changelog-item">
          <div class="title">🎨 場景角色調色盤</div>
          <div class="desc">右鍵角色可選原色或 8 個基本色，選色會同步新增或更新 <code>角色.顏色("#色碼")</code>，也能直接手動輸入色碼。</div>
        </div>

        <h4 style="margin: 24px 0 10px 0; color: #757575; border-bottom: 2px solid #f5f5f5; padding-bottom: 6px; font-size: 14px;">🚀 v1.2 更新回顧</h4>
        <div class="changelog-item">
          <div class="title">👯 多實例與群體碰撞支援</div>
          <div class="desc">同名角色（如多個「金幣」）不再互相覆蓋！v1.5 起，<code>碰到("金幣")</code> 固定回傳 True／False；要取得實際物件請使用 <code>目標 = 貓.碰到哪一個("金幣")</code>。</div>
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
          <div class="desc">v1.1 首次加入刪除能力；v1.5 已統一為 <code>金幣.刪除()</code>，英文使用 <code>coin.delete()</code>。</div>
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

// 範例遊戲庫：依 v1.5 九階段教學漸進順序提供
const TUTORIAL_EXAMPLES = [
  {
    name: '① 建立場景：我的第一個角色',
    desc: '💡 基礎第一步：建立背景、角色與標題文字，不需要 def 或縮排。',
    nameEn: '① Stage 1: My First Sprite',
    descEn: '💡 Create background, sprite, and text title without functions or indents.',
    code: `背景("草原")
貓 = 角色("貓", x=100, y=200, 大小=64)
標題 = 文字("歡迎來到 GameBook！", x=320, y=60, 大小=24, 顏色="#ff9800")`,
    codeEn: `background("草原")
cat = sprite("貓", x=100, y=200, size=64)
title = text("Welcome to GameBook!", x=320, y=60, size=24, color="#ff9800")`
  },
  {
    name: '② 依序動作：角色走一走',
    desc: '💡 單行動作依程式碼順序排隊播放，用等待控制節奏，最後說話並播放音效。',
    nameEn: '② Stage 2: Sprite Movement Sequence',
    descEn: '💡 Actions play in sequence one by one, controlled with wait times.',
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
    name: '③ 玩家控制：一行方向鍵',
    desc: '💡 一行啟用方向鍵控制，限制在畫面內，碰到金幣自動收集刪除！',
    nameEn: '③ Stage 3: Arrow Key Control',
    descEn: '💡 One-line arrow key controls with screen boundaries and auto-collect on collision.',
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
    name: '④ 遊戲狀態：我的第一個分數',
    desc: '💡 自動在畫布顯示分數 HUD，吃到金幣跳躍並隨機移動位置。',
    nameEn: '④ Stage 4: My First Score',
    descEn: '💡 Auto canvas score HUD, jump on collecting coin, and randomize position.',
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
    name: '⑤ 條件判斷：如果答案正確',
    desc: '💡 使用隨機數與 if / else 條件判斷，讓角色依結果變色並說話。',
    nameEn: '⑤ Stage 5: Condition & Random',
    descEn: '💡 Use random_number and if/else conditions to change sprite color and speech.',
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
    name: '⑥ 固定次數：重複五次',
    desc: '💡 for 迴圈逐次排隊移動，能清楚看見每一步的移動過程。',
    nameEn: '⑥ Stage 6: For Loop (5 Times)',
    descEn: '💡 For loop actions queue smoothly so each step can be clearly observed.',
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
    name: '⑦ 條件循環：走到終點',
    desc: '💡 while 迴圈持續移動直到滿足條件，內建安全保護防卡死。',
    nameEn: '⑦ Stage 7: While Loop & Guard',
    descEn: '💡 While loop keeps moving until condition met, with built-in freeze protection.',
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
    name: '⑧ 發生事情時：事件導向回呼',
    desc: '💡 包含碰到時、點擊時、倒數結束時與生命歸零時等完整事件整合！',
    nameEn: '⑧ Stage 8: Event-Driven Callbacks',
    descEn: '💡 Complete event integration: on_collision, on_click, on_timer_end, on_zero_lives.',
    code: `背景("夜晚")
貓 = 角色("貓", x=100, y=200)
幽靈 = 角色("幽靈", x=500, y=200)
加分按鈕 = 按鈕("點我多拿 1 分", x=240, y=360, 寬度=180, 高度=46)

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

def 按鈕加分():
    音效("金幣")
    加分(1)

def 時間到():
    遊戲結束(f"時間到！獲得 {目前分數()} 分", 成功=True)

def 沒生命了():
    遊戲結束("生命值歸零，再接再厲！", 成功=False)

貓.碰到時(幽靈, 撞到幽靈)
加分按鈕.點擊時(按鈕加分)
倒數結束時(時間到)
生命歸零時(沒生命了)`,
    codeEn: `background("夜晚")
cat = sprite("貓", x=100, y=200)
ghost = sprite("幽靈", x=500, y=200)
add_btn = button("Click for +1 pt", x=240, y=360, width=180, height=46)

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
    name: '⑨ 遊戲引擎：即時更新生命週期',
    desc: '💡 進階：像真正遊戲引擎一樣，使用 def 開始() 與 def 更新(秒差) 即時運作。',
    nameEn: '⑨ Stage 9: Engine Lifecycle',
    descEn: '💡 Advanced: Real-time update loop using def start() and def update(dt).',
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

// 指令表：依功能分類與難度分級（入門初階 / 進階語法）
const TUTORIAL_COMMANDS = [
  // ── 🎬 依序動作（動畫佇列 — 會一行一行依序排隊播放）────────
  { isCategory: true, tier: 'basic', zh: '🎬 依序動作（動畫佇列 — 一行一行排隊播放）', en: '🎬 Sequential Actions (Queued Animations)' },
  ['往右 / 往左 / 往上 / 往下', 'move_right / move_left / move_up / move_down', '讓角色平滑移動指定距離（排隊播放）', '貓.往右(100)', 'cat.move_right(100)'],
  ['等待(0.5)', 'wait(0.5)', '在動作佇列中原地等待指定秒數', '貓.往右(100)\n等待(0.5)\n貓.往下(100)', 'cat.move_right(100)\nwait(0.5)\ncat.move_down(100)'],

  // ── 🎮 玩家控制與持續移動（立即生效、持續運作）────────
  { isCategory: true, tier: 'basic', zh: '🎮 玩家控制與持續移動（立即生效、持續運作）', en: '🎮 Player Controls & Continuous Movement' },
  ['使用方向鍵(速度=180)', 'use_arrow_keys(speed=180)', '一行啟用方向鍵連續控制，不需要 def 更新()', '貓.使用方向鍵(速度=180)', 'cat.use_arrow_keys(speed=180)'],
  ['使用按鍵("a", "d", "w", "s", 速度=180)', 'use_keys("a", "d", "w", "s", speed=180)', '自訂左、右、上、下四個控制鍵', '貓.使用按鍵("a", "d", "w", "s", 速度=180)', 'cat.use_keys("a", "d", "w", "s", speed=180)'],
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
  
  const egOptions = TUTORIAL_EXAMPLES.map((eg, i) => `<option value="${i}">${eg.name}</option>`).join('')

  overlay.innerHTML = `
    <div class="modal tut-modal">
      <h3>📖 教學</h3>
      <div class="tut-tabs">
        <button class="tut-tab active" data-tab="start">① 怎麼玩</button>
        <button class="tut-tab" data-tab="commands">② 指令表</button>
        <button class="tut-tab" data-tab="keys">③ 鍵盤鍵位</button>
        <button class="tut-tab" data-tab="example">④ 範例遊戲</button>
        <button class="tut-tab" data-tab="upgrade">⑤ 升級指南</button>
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
          <strong>挑選範例：</strong>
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
        <button class="tut-copy">📋 複製到編輯器</button>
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

  // 範例切換邏輯
  const sel = overlay.querySelector('#tut-eg-select')
  const descEl = overlay.querySelector('#tut-eg-desc')
  const codeEl = overlay.querySelector('#tut-eg-code')
  let exampleLanguage = 'zh'
  const renderExample = () => {
    const eg = TUTORIAL_EXAMPLES[sel.value]
    descEl.textContent = exampleLanguage === 'en' ? eg.descEn : eg.desc
    codeEl.textContent = exampleLanguage === 'en' ? eg.codeEn : eg.code
    ;[...sel.options].forEach((option, index) => {
      const item = TUTORIAL_EXAMPLES[index]
      option.textContent = exampleLanguage === 'en' ? item.nameEn : item.name
    })
  }
  sel.addEventListener('change', () => {
    renderExample()
  })
  overlay.querySelectorAll('[data-example-language]').forEach((button) => {
    button.addEventListener('click', () => {
      exampleLanguage = button.dataset.exampleLanguage
      overlay.querySelectorAll('[data-example-language]').forEach((item) => item.classList.toggle('active', item === button))
      renderExample()
    })
  })

  overlay.querySelector('.tut-copy').addEventListener('click', () => {
    const eg = TUTORIAL_EXAMPLES[sel.value]
    const exampleCode = exampleLanguage === 'en' ? eg.codeEn : eg.code
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: exampleCode } })
    showMessage('📋 範例已貼進編輯器，按 ▶ 執行！')
    overlay.remove()
  })

  overlay.querySelector('.pe-close').addEventListener('click', () => overlay.remove())
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove()
  })
  document.body.appendChild(overlay)
}
