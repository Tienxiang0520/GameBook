// src/scene.js — v1.3 Scene 編輯模式
// 程式碼是唯一資料來源：解析頂層的背景()/角色()/文字() 建立預覽；拖曳或縮放時只改該行參數。

import { findAsset, loadAssetImage } from './assets.js'

const BG_RE = /^\s*(背景|background)\(\s*(["'])(.*?)\2\s*\)\s*(?:#.*)?$/u
const COLOR_RE = /^([\p{L}_][\p{L}\p{N}_]*)\s*\.\s*(顏色|set_color)\(\s*(["'])(.*?)\3\s*\)\s*(#.*)?$/u
const CALL_RE = /^(\s*)(?:([\p{L}_][\p{L}\p{N}_]*)\s*=\s*)?([\p{L}_][\p{L}\p{N}_]*)\s*\(([\s\S]*)\)\s*(#.*)?$/u
const NUMBER_RE = /^-?\d+(?:\.\d+)?$/
const ROLE_COMMANDS = new Set(['角色', 'sprite'])
const TEXT_COMMANDS = new Set(['文字', 'text'])
const UI_TYPES = {
  按鈕: 'button', 輸入框: 'input', 圖片: 'image', 面板: 'panel', 勾選框: 'checkbox',
  滑桿: 'slider', 進度條: 'progress', 對話框: 'dialog', 選項按鈕: 'options', 清單: 'list', 提示框: 'toast',
  button: 'button', input_box: 'input', image: 'image', panel: 'panel', checkbox: 'checkbox',
  slider: 'slider', progress_bar: 'progress', dialog: 'dialog', option_buttons: 'options', list_box: 'list', toast: 'toast',
}
const FIRST_ARGUMENT_NAMES = {
  角色: ['名字'], sprite: ['name'],
  文字: ['內容'], text: ['content'],
  輸入框: ['提示'], input_box: ['placeholder'],
  按鈕: ['內容'], button: ['text'],
  圖片: ['素材'], image: ['asset'],
  面板: ['標題'], panel: ['title'],
  勾選框: ['內容'], checkbox: ['text'],
  滑桿: ['內容'], slider: ['text'],
  進度條: ['內容'], progress_bar: ['text'],
  對話框: ['內容'], dialog: ['text'],
  選項按鈕: ['選項'], option_buttons: ['options'],
  清單: ['選項'], list_box: ['options'],
  提示框: ['內容'], toast: ['text'],
}
const SCENE_COLORS = [
  { label: '原色', value: '原色', color: 'transparent' },
  { label: '紅色', value: '#ef5350', color: '#ef5350' },
  { label: '橘色', value: '#ff9800', color: '#ff9800' },
  { label: '黃色', value: '#fdd835', color: '#fdd835' },
  { label: '綠色', value: '#43a047', color: '#43a047' },
  { label: '藍色', value: '#1e88e5', color: '#1e88e5' },
  { label: '紫色', value: '#8e24aa', color: '#8e24aa' },
  { label: '黑色', value: '#263238', color: '#263238' },
  { label: '白色', value: '#ffffff', color: '#ffffff' },
]

function parenthesisDepth(source) {
  let depth = 0
  let quote = null
  let escaped = false
  for (const char of source) {
    if (escaped) {
      escaped = false
      continue
    }
    if (quote) {
      if (char === '\\') escaped = true
      else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") quote = char
    else if (char === '(') depth++
    else if (char === ')') depth--
  }
  return depth
}

function splitArguments(source) {
  const parts = []
  let start = 0
  let depth = 0
  let quote = null
  let escaped = false
  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    if (escaped) {
      escaped = false
      continue
    }
    if (quote) {
      if (char === '\\') escaped = true
      else if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") quote = char
    else if (char === '(' || char === '[' || char === '{') depth++
    else if (char === ')' || char === ']' || char === '}') depth--
    else if (char === ',' && depth === 0) {
      parts.push(source.slice(start, index).trim())
      start = index + 1
    }
  }
  const tail = source.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
}

function parseCall(statement) {
  const match = statement.match(CALL_RE)
  if (!match) return null
  const positional = []
  const named = new Map()
  for (const token of splitArguments(match[4])) {
    const keyword = token.match(/^([\p{L}_][\p{L}\p{N}_]*)\s*=\s*([\s\S]+)$/u)
    if (keyword) named.set(keyword[1], keyword[2].trim())
    else positional.push(token)
  }
  return {
    indent: match[1],
    variable: match[2] || null,
    command: match[3],
    positional,
    named,
    namedArgs: named.size > 0,
    comment: match[5] || '',
  }
}

function callArgument(call, index, names = []) {
  for (const name of names) {
    if (call.named.has(name)) return call.named.get(name)
  }
  return call.positional[index]
}

function stringArgument(value) {
  const source = String(value ?? '').trim()
  const quote = source[0]
  if ((quote !== '"' && quote !== "'") || source.at(-1) !== quote) return null
  const inner = source.slice(1, -1)
  try {
    if (quote === '"') return JSON.parse(source)
  } catch {
    return inner
  }
  return inner.replace(/\\'/g, "'").replace(/\\\\/g, '\\')
}

function numberArgument(value, fallback) {
  const source = String(value ?? '').trim()
  return NUMBER_RE.test(source) ? Number(source) : fallback
}

export function parseScene(code) {
  const lines = code.split('\n')
  const sprites = []
  const texts = []
  const uis = []
  const colors = new Map()
  let background = null
  let offset = 0

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]
    const textStart = /^(?:[\p{L}_][\p{L}\p{N}_]*\s*=\s*)?(?:文字|text)\s*\(/u.test(line)
    if (textStart) {
      let statement = line
      let endIndex = index
      let statementTo = offset + line.length
      while (parenthesisDepth(statement) > 0 && endIndex + 1 < lines.length) {
        endIndex++
        statement += '\n' + lines[endIndex]
        statementTo += 1 + lines[endIndex].length
      }
      const call = parseCall(statement)
      const content = call && TEXT_COMMANDS.has(call.command)
        ? stringArgument(callArgument(call, 0, FIRST_ARGUMENT_NAMES[call.command]))
        : null
      if (call && content != null) {
        texts.push({
          kind: 'text',
          variable: call.variable,
          command: call.command,
          text: content,
          x: numberArgument(callArgument(call, 1, ['x']), 320),
          y: numberArgument(callArgument(call, 2, ['y']), 60),
          size: numberArgument(callArgument(call, 3, ['大小', 'size']), 24),
          color: stringArgument(callArgument(call, 4, ['顏色', 'color'])) || '#333333',
          namedArgs: call.namedArgs,
          comment: call.comment,
          lineIndex: index,
          from: offset,
          to: statementTo,
        })
      }
      index = endIndex
      offset = statementTo + 1
      continue
    }
    // v1.3 只解析最外層，def/if 內的動態角色留給 Game 執行。
    if (/^\s/.test(line)) {
      offset += line.length + 1
      continue
    }
    const call = parseCall(line)
    const uiType = call ? UI_TYPES[call.command] : null
    const uiLabel = call && uiType
      ? stringArgument(callArgument(call, 0, FIRST_ARGUMENT_NAMES[call.command]))
      : null
    if (call?.variable && uiType && uiLabel != null) {
      const isButton = uiType === 'button'
      uis.push({
        kind: 'ui',
        variable: call.variable,
        type: uiType,
        command: call.command,
        label: uiLabel,
        x: numberArgument(callArgument(call, 1, ['x']), 220),
        y: numberArgument(callArgument(call, 2, ['y']), isButton ? 220 : 160),
        width: numberArgument(callArgument(call, 3, ['寬度', 'width']), isButton ? 180 : 220),
        height: numberArgument(callArgument(call, 4, ['高度', 'height']), isButton ? 56 : 46),
        namedArgs: call.namedArgs,
        comment: call.comment,
        lineIndex: index,
        from: offset,
        to: offset + line.length,
      })
      offset += line.length + 1
      continue
    }
    const roleName = call && ROLE_COMMANDS.has(call.command)
      ? stringArgument(callArgument(call, 0, FIRST_ARGUMENT_NAMES[call.command]))
      : null
    if (call?.variable && roleName != null) {
      sprites.push({
        variable: call.variable,
        command: call.command,
        name: roleName,
        x: numberArgument(callArgument(call, 1, ['x']), 200),
        y: numberArgument(callArgument(call, 2, ['y']), 200),
        size: numberArgument(callArgument(call, 3, ['大小', 'size']), 32),
        namedArgs: call.namedArgs,
        comment: call.comment,
        lineIndex: index,
        from: offset,
        to: offset + line.length,
      })
    } else {
      const bg = line.match(BG_RE)
      if (bg) {
        background = bg[3]
      }
      if (!bg) {
        const color = line.match(COLOR_RE)
        if (color) {
          colors.set(color[1], {
            command: color[2],
            value: color[4],
            comment: color[5] || '',
            lineIndex: index,
            from: offset,
            to: offset + line.length,
          })
        }
      }
    }
    offset += line.length + 1
  }
  for (const sprite of sprites) {
    sprite.colorMeta = colors.get(sprite.variable) || null
    sprite.tint = sprite.colorMeta?.value || '原色'
  }
  for (const ui of uis) {
    ui.colorMeta = colors.get(ui.variable) || null
    ui.tint = ui.colorMeta?.value || '原色'
  }
  return { background, sprites, texts, uis }
}

function integer(value) {
  return Math.round(Number(value) || 0)
}

function roleLine(meta, x, y, size) {
  const comment = meta.comment ? ' ' + meta.comment.trimStart() : ''
  const command = meta.command || '角色'
  const args = meta.namedArgs
    ? `${JSON.stringify(meta.name)}, x=${integer(x)}, y=${integer(y)}, ${command === 'sprite' ? 'size' : '大小'}=${integer(size)}`
    : `${JSON.stringify(meta.name)}, ${integer(x)}, ${integer(y)}, ${integer(size)}`
  return `${meta.variable} = ${command}(${args})${comment}`
}

function textLine(meta, x, y, size, color = meta.color) {
  const comment = meta.comment ? ' ' + meta.comment.trimStart() : ''
  const assignment = meta.variable ? `${meta.variable} = ` : ''
  const command = meta.command || '文字'
  const args = meta.namedArgs
    ? `${JSON.stringify(meta.text)}, x=${integer(x)}, y=${integer(y)}, ${command === 'text' ? 'size' : '大小'}=${integer(size)}, ${command === 'text' ? 'color' : '顏色'}=${JSON.stringify(color || '#333333')}`
    : `${JSON.stringify(meta.text)}, ${integer(x)}, ${integer(y)}, ${integer(size)}, ${JSON.stringify(color || '#333333')}`
  return `${assignment}${command}(${args})${comment}`
}

function uiLine(meta, x, y, width, height) {
  const comment = meta.comment ? ' ' + meta.comment.trimStart() : ''
  const english = /^[a-z_]+$/.test(meta.command)
  const args = meta.namedArgs
    ? `${JSON.stringify(meta.label)}, x=${integer(x)}, y=${integer(y)}, ${english ? 'width' : '寬度'}=${integer(width)}, ${english ? 'height' : '高度'}=${integer(height)}`
    : `${JSON.stringify(meta.label)}, ${integer(x)}, ${integer(y)}, ${integer(width)}, ${integer(height)}`
  return `${meta.variable} = ${meta.command}(${args})${comment}`
}

export class SceneController {
  constructor({ canvas, world, getCode, replaceRange, replaceChanges, showMessage, onSelectionChange }) {
    this.canvas = canvas
    this.world = world
    this.getCode = getCode
    this.replaceRange = replaceRange
    this.replaceChanges = replaceChanges
    this.showMessage = showMessage
    this.onSelectionChange = onSelectionChange
    this.active = true
    this.selected = null
    this.pointerAction = null
    this.refreshToken = 0

    canvas.addEventListener('pointerdown', (event) => this.onPointerDown(event))
    canvas.addEventListener('pointermove', (event) => this.onPointerMove(event))
    canvas.addEventListener('pointerup', (event) => this.onPointerUp(event))
    canvas.addEventListener('pointercancel', (event) => this.onPointerUp(event))
    canvas.addEventListener('contextmenu', (event) => this.onContextMenu(event))
    this.createContextMenu()
  }

  createContextMenu() {
    this.contextMenu = document.createElement('div')
    this.contextMenu.className = 'asset-context-menu scene-context-menu'
    this.contextMenu.hidden = true

    const colorTitle = document.createElement('div')
    colorTitle.className = 'scene-color-title'
    colorTitle.textContent = '🎨 改變顏色'
    this.contextMenu.appendChild(colorTitle)

    const palette = document.createElement('div')
    palette.className = 'scene-color-palette'
    for (const color of SCENE_COLORS) {
      const button = document.createElement('button')
      button.type = 'button'
      button.title = color.label
      button.setAttribute('aria-label', color.label)
      button.style.background = color.color
      if (color.value === '原色') {
        button.className = 'scene-color-original'
        button.textContent = '↺'
      }
      button.addEventListener('click', (event) => {
        event.stopPropagation()
        const item = this.contextTarget
        this.contextMenu.hidden = true
        if (item) this.setItemColor(item, color.value, color.label)
      })
      palette.appendChild(button)
    }
    this.contextMenu.appendChild(palette)

    const duplicateItem = document.createElement('div')
    duplicateItem.className = 'ctx-item scene-duplicate-item'
    duplicateItem.textContent = '📄 複製角色'
    this.contextMenu.appendChild(duplicateItem)

    const deleteItem = document.createElement('div')
    deleteItem.className = 'ctx-item danger scene-delete-item'
    this.contextMenu.appendChild(deleteItem)
    document.body.appendChild(this.contextMenu)

    duplicateItem.addEventListener('click', (event) => {
      event.stopPropagation()
      const sprite = this.contextTarget
      this.contextMenu.hidden = true
      if (sprite && sprite.sceneMeta?.kind !== 'text') this.duplicateSprite(sprite)
    })

    deleteItem.addEventListener('click', (event) => {
      event.stopPropagation()
      const sprite = this.contextTarget
      this.contextMenu.hidden = true
      if (sprite) this.deleteItem(sprite)
    })
    document.addEventListener('click', () => {
      this.contextMenu.hidden = true
    })
  }

  setActive(active) {
    this.active = active
    this.pointerAction = null
    if (!active) {
      this.selected = null
      this.notifySelection(false)
    }
    this.canvas.classList.toggle('scene-editing', active)
  }

  async refresh() {
    if (!this.active) return
    const token = ++this.refreshToken
    const scene = parseScene(this.getCode())
    const selectedMeta = this.selected?.sceneMeta
    const selectedKey = selectedMeta?.kind === 'text'
      ? `text:${selectedMeta.lineIndex}`
      : selectedMeta?.kind === 'ui'
        ? `ui:${selectedMeta.variable}`
        : `sprite:${selectedMeta?.variable || ''}`
    this.selected = null
    this.world.clear()

    if (scene.background) {
      const asset = findAsset(scene.background, 'image')
      if (asset) {
        loadAssetImage(asset).then((image) => {
          if (this.active && token === this.refreshToken) {
            this.world.setBackgroundImage(image)
            this.render()
          }
        }).catch(() => {})
      }
    }

    for (const meta of scene.sprites) {
      const size = Math.max(16, Math.min(256, meta.size))
      const sprite = this.world.addSprite(meta.name, null, meta.x, meta.y, size)
      sprite.sceneMeta = meta
      sprite.顏色(meta.tint)
      if (`sprite:${meta.variable}` === selectedKey) this.selected = sprite
      const asset = findAsset(meta.name, 'image')
      if (asset) {
        loadAssetImage(asset).then((image) => {
          if (this.active && token === this.refreshToken && this.world.sprites.has(sprite)) {
            sprite.image = image
            sprite.tintCache = null
            this.render()
          }
        }).catch(() => {})
      }
    }
    for (const meta of scene.texts) {
      const text = this.world.addText(meta.text, meta.x, meta.y, meta.size, meta.color, false)
      text.sceneMeta = meta
      if (`text:${meta.lineIndex}` === selectedKey) this.selected = text
    }
    for (const meta of scene.uis) {
      const item = this.world.addUiElement(meta.type, meta.label, meta.x, meta.y, meta.width, meta.height)
      item.sceneMeta = meta
      item.顏色(meta.tint)
      if (`ui:${meta.variable}` === selectedKey) this.selected = item
      if (meta.type === 'image') {
        const asset = findAsset(meta.label, 'image')
        if (asset) {
          loadAssetImage(asset).then((image) => {
            if (this.active && token === this.refreshToken && this.world.uiElements.includes(item)) {
              item.image = image
              this.render()
            }
          }).catch(() => {})
        }
      }
    }
    this.notifySelection(false)
    this.render()
  }

  selectionRanges() {
    const meta = this.selected?.sceneMeta
    if (!meta) return []
    const ranges = [{ from: meta.from, to: meta.to }]
    if (meta.colorMeta) ranges.push({ from: meta.colorMeta.from, to: meta.colorMeta.to })
    return ranges
  }

  notifySelection(scroll = true) {
    this.onSelectionChange?.(this.selectionRanges(), scroll)
  }

  render() {
    if (!this.active) return
    this.world.render()
    this.world.renderSelection(this.selected)
  }

  point(event) {
    const rect = this.canvas.getBoundingClientRect()
    return {
      x: (event.clientX - rect.left) * this.canvas.width / rect.width,
      y: (event.clientY - rect.top) * this.canvas.height / rect.height,
    }
  }

  itemBounds(item) {
    return item.sceneMeta?.kind === 'text' ? this.world.textBounds(item) : item
  }

  itemAt(point) {
    for (let i = this.world.uiElements.length - 1; i >= 0; i--) {
      const item = this.world.uiElements[i]
      if (point.x >= item.x && point.x <= item.x + item.w &&
          point.y >= item.y && point.y <= item.y + item.h) return item
    }
    for (let i = this.world.texts.length - 1; i >= 0; i--) {
      const text = this.world.texts[i]
      const bounds = this.world.textBounds(text)
      if (point.x >= bounds.x && point.x <= bounds.x + bounds.w &&
          point.y >= bounds.y && point.y <= bounds.y + bounds.h) return text
    }
    const sprites = [...this.world.sprites]
    for (let i = sprites.length - 1; i >= 0; i--) {
      const sprite = sprites[i]
      if (point.x >= sprite.x && point.x <= sprite.x + sprite.w &&
          point.y >= sprite.y && point.y <= sprite.y + sprite.h) return sprite
    }
    return null
  }

  onPointerDown(event) {
    if (!this.active || event.button !== 0) return
    const point = this.point(event)
    const selectedBounds = this.selected ? this.itemBounds(this.selected) : null
    const handle = this.selected &&
      Math.abs(point.x - (selectedBounds.x + selectedBounds.w)) <= 14 &&
      Math.abs(point.y - (selectedBounds.y + selectedBounds.h)) <= 14
    const target = handle ? this.selected : this.itemAt(point)
    this.selected = target
    if (!target) {
      this.notifySelection()
      this.render()
      return
    }
    this.notifySelection()
    this.canvas.setPointerCapture(event.pointerId)
    this.pointerAction = {
      type: handle ? 'resize' : 'move',
      pointerId: event.pointerId,
      start: point,
      x: target.x,
      y: target.y,
      size: target.sceneMeta?.kind === 'text' ? target.size : target.w,
      width: target.w,
      height: target.h,
    }
    this.render()
  }

  onPointerMove(event) {
    if (!this.active || !this.pointerAction || !this.selected) return
    const point = this.point(event)
    const action = this.pointerAction
    if (action.type === 'move') {
      this.selected.x = integer(action.x + point.x - action.start.x)
      this.selected.y = integer(action.y + point.y - action.start.y)
    } else {
      const delta = Math.max(point.x - action.start.x, point.y - action.start.y)
      const kind = this.selected.sceneMeta?.kind
      if (kind === 'text') {
        this.selected.size = Math.max(12, Math.min(120, integer(action.size + delta)))
      } else if (kind === 'ui') {
        this.selected.w = Math.max(80, Math.min(480, integer(action.width + point.x - action.start.x)))
        this.selected.h = Math.max(36, Math.min(180, integer(action.height + point.y - action.start.y)))
      } else {
        const size = Math.max(16, Math.min(256, integer(action.size + delta)))
        this.selected.w = size
        this.selected.h = size
      }
    }
    this.render()
  }

  onPointerUp(event) {
    if (!this.pointerAction || event.pointerId !== this.pointerAction.pointerId || !this.selected) return
    const meta = this.selected.sceneMeta
    const replacement = meta.kind === 'text'
      ? textLine(meta, this.selected.x, this.selected.y, this.selected.size, this.selected.color)
      : meta.kind === 'ui'
        ? uiLine(meta, this.selected.x, this.selected.y, this.selected.w, this.selected.h)
        : roleLine(meta, this.selected.x, this.selected.y, this.selected.w)
    this.pointerAction = null
    this.replaceRange(meta.from, meta.to, replacement)
  }

  onContextMenu(event) {
    if (!this.active) return
    event.preventDefault()
    const item = this.itemAt(this.point(event))
    if (!item) {
      this.contextMenu.hidden = true
      return
    }
    this.selected = item
    this.contextTarget = item
    this.notifySelection()
    this.render()
    const isText = item.sceneMeta?.kind === 'text'
    const isUi = item.sceneMeta?.kind === 'ui'
    const canColor = !isUi || item.sceneMeta?.type !== 'image'
    const deleteItem = this.contextMenu.querySelector('.scene-delete-item')
    deleteItem.textContent = isText
      ? `🗑️ 刪除文字「${item.text}」`
      : isUi
        ? `🗑️ 刪除${item.sceneMeta.command}「${item.label}」`
        : `🗑️ 刪除角色「${item.sceneMeta.variable}」`
    this.contextMenu.querySelector('.scene-color-title').hidden = !canColor
    this.contextMenu.querySelector('.scene-color-palette').hidden = !canColor
    this.contextMenu.querySelector('.scene-duplicate-item').hidden = isText || isUi
    this.contextMenu.style.left = Math.min(event.clientX, window.innerWidth - 190) + 'px'
    this.contextMenu.style.top = Math.max(8, Math.min(event.clientY, window.innerHeight - 275)) + 'px'
    this.contextMenu.hidden = false
  }

  deleteItem(item) {
    const meta = item.sceneMeta
    if (!meta) return
    const code = this.getCode()
    const ranges = [this.lineRemoval(meta, code)]
    if (meta.kind !== 'text' && meta.colorMeta) ranges.push(this.lineRemoval(meta.colorMeta, code))
    ranges.sort((a, b) => a.from - b.from)
    const merged = []
    for (const range of ranges) {
      const last = merged[merged.length - 1]
      if (last && range.from <= last.to) last.to = Math.max(last.to, range.to)
      else merged.push({ ...range })
    }
    this.selected = null
    this.contextTarget = null
    this.notifySelection(false)
    if (meta.kind === 'text') this.world.texts = this.world.texts.filter((text) => text !== item)
    else if (meta.kind === 'ui') this.world.removeUiElement(item)
    else this.world.removeSprite(item)
    this.render()
    this.replaceChanges(merged.map((range) => ({ ...range, insert: '' })))
    this.showMessage?.(meta.kind === 'text'
      ? `🗑️ 已從場景刪除文字「${meta.text}」`
      : meta.kind === 'ui'
        ? `🗑️ 已從場景刪除「${meta.variable}」`
        : `🗑️ 已從場景刪除「${meta.variable}」`)
  }

  lineRemoval(meta, code) {
    let from = meta.from
    let to = meta.to
    if (code[to] === '\n') to++
    else if (from > 0 && code[from - 1] === '\n') from--
    return { from, to }
  }

  setItemColor(item, value, label) {
    const meta = item.sceneMeta
    if (!meta) return
    if (meta.kind === 'text') {
      const color = value === '原色' ? '#333333' : value
      this.replaceRange(meta.from, meta.to, textLine(meta, item.x, item.y, item.size, color))
      this.showMessage?.(`🎨 文字「${meta.text}」已改成${label}`)
      return
    }
    const colorCommand = meta.colorMeta?.command || (meta.command && /^[a-z_]+$/.test(meta.command) ? 'set_color' : '顏色')
    const line = `${meta.variable}.${colorCommand}(${JSON.stringify(value)})`
    if (meta.colorMeta) {
      const comment = meta.colorMeta.comment ? ' ' + meta.colorMeta.comment.trimStart() : ''
      this.replaceRange(meta.colorMeta.from, meta.colorMeta.to, line + comment)
    } else {
      const afterRole = meta.to
      this.replaceRange(afterRole, afterRole, `\n${line}`)
    }
    this.showMessage?.(`🎨「${meta.variable}」已改成${label}`)
  }

  duplicateSprite(sprite) {
    const meta = sprite.sceneMeta
    if (!meta) return
    const code = this.getCode()
    const variable = createUniqueVariable(code, meta.name)
    const size = Math.max(16, Math.min(256, integer(sprite.w)))
    const x = Math.max(0, Math.min(this.canvas.width - size, integer(sprite.x + 44)))
    const y = Math.max(0, Math.min(this.canvas.height - size, integer(sprite.y + 44)))
    const roleCommand = meta.command || '角色'
    const colorCommand = roleCommand === 'sprite' ? 'set_color' : '顏色'
    const lines = [roleLine({ ...meta, variable, comment: '' }, x, y, size)]
    if (meta.colorMeta) lines.push(`${variable}.${colorCommand}(${JSON.stringify(meta.tint)})`)
    const insertAt = meta.colorMeta?.to ?? meta.to
    this.replaceRange(insertAt, insertAt, `\n${lines.join('\n')}`)
    this.showMessage?.(`📄 已複製「${meta.variable}」成「${variable}」`)
  }
}

export function createUniqueVariable(code, assetName) {
  let base = String(assetName).replace(/[^\p{L}\p{N}_]/gu, '') || '角色'
  if (/^\p{N}/u.test(base)) base = '角色' + base
  const scene = parseScene(code)
  const used = new Set([
    ...scene.sprites.map((sprite) => sprite.variable),
    ...scene.texts.map((text) => text.variable).filter(Boolean),
    ...scene.uis.map((item) => item.variable),
  ])
  if (!used.has(base)) return base
  let suffix = 2
  while (used.has(base + suffix)) suffix++
  return base + suffix
}

export function sceneInsertPosition(code) {
  const match = code.match(/^def\s+(?:更新|update)\s*\(/m)
  return match ? match.index : code.length
}
