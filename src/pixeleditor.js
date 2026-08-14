// src/pixeleditor.js — 像素畫編輯器（第 16-17 步）
// 畫角色（16x16 / 32x32）或背景（128x128），存成 PNG 進素材庫。

import { addUploadedAsset } from './assets.js'

const PALETTE = [
  '#000000', '#ffffff', '#ef5350', '#ff9800', '#ffeb3b', '#66bb6a',
  '#29b6f6', '#42a5f5', '#7e57c2', '#ab47bc', '#ec407a', '#8d6e63',
  '#78909c', '#4caf50', '#ff7043', '#9ccc65',
]

// v1 只支援 16x16（使用者裁定：32x32 / 128x128 先不做；
// 背景靠網路下載進 assets/，或小孩自己用內建色）
const SIZES = [
  { label: '16x16', n: 16 },
]

export function openPixelEditor({ onSaved } = {}) {
  const overlay = document.createElement('div')
  overlay.className = 'modal-overlay'
  overlay.innerHTML = `
    <div class="modal">
      <h3>🎨 像素畫編輯器</h3>
      <div class="pe-row">
        <select class="pe-size">
          ${SIZES.map((s, i) => `<option value="${s.n}" ${i === 0 ? 'selected' : ''}>${s.label}</option>`).join('')}
        </select>
        <button class="pe-clear">🗑 清空</button>
      </div>
      <canvas class="pe-canvas" width="384" height="384"></canvas>
      <div class="pe-palette"></div>
      <div class="pe-row">
        <input class="pe-name" placeholder="畫的名字（例：貓咪）" value="我的畫">
        <button class="pe-save">💾 存進素材庫</button>
      </div>
      <button class="pe-close">✖ 關閉</button>
    </div>
  `
  document.body.appendChild(overlay)

  const canvas = overlay.querySelector('.pe-canvas')
  const ctx = canvas.getContext('2d')
  const sizeSel = overlay.querySelector('.pe-size')
  const nameInput = overlay.querySelector('.pe-name')
  const paletteEl = overlay.querySelector('.pe-palette')

  let n = Number(sizeSel.value)
  let grid = new Array(n * n).fill(null)
  let color = PALETTE[0]
  let tool = 'brush' // brush | eraser
  let drawing = false

  function cellSize() {
    // 讓整個畫布維持 384px 左右
    return Math.max(2, Math.floor(384 / n))
  }

  function drawGrid() {
    const cs = cellSize()
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const c = grid[y * n + x]
        if (c) {
          ctx.fillStyle = c
          ctx.fillRect(x * cs, y * cs, cs, cs)
        }
      }
    }
    // 格線
    ctx.strokeStyle = '#ddd'
    ctx.lineWidth = 1
    for (let i = 0; i <= n; i++) {
      ctx.beginPath()
      ctx.moveTo(i * cs, 0)
      ctx.lineTo(i * cs, canvas.height)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(0, i * cs)
      ctx.lineTo(canvas.width, i * cs)
      ctx.stroke()
    }
  }

  function cellFromEvent(e) {
    const rect = canvas.getBoundingClientRect()
    const cs = cellSize()
    const x = Math.floor((e.clientX - rect.left) / cs)
    const y = Math.floor((e.clientY - rect.top) / cs)
    return { x, y }
  }

  function paintAt(e) {
    const { x, y } = cellFromEvent(e)
    if (x < 0 || y < 0 || x >= n || y >= n) return
    grid[y * n + x] = tool === 'eraser' ? null : color
    drawGrid()
  }

  canvas.addEventListener('mousedown', (e) => {
    drawing = true
    paintAt(e)
  })
  canvas.addEventListener('mousemove', (e) => {
    if (drawing) paintAt(e)
  })
  window.addEventListener('mouseup', () => { drawing = false })
  canvas.addEventListener('mouseleave', () => { drawing = false })

  // 色盤
  for (const c of PALETTE) {
    const sw = document.createElement('button')
    sw.className = 'pe-swatch'
    sw.style.background = c
    sw.addEventListener('click', () => {
      color = c
      tool = 'brush'
      paletteEl.querySelectorAll('.pe-swatch').forEach((s) => s.classList.remove('active'))
      sw.classList.add('active')
    })
    if (c === PALETTE[0]) sw.classList.add('active')
    paletteEl.appendChild(sw)
  }

  // 橡皮擦 = 點色盤的白色？不，加一個擦子按鈕
  const eraser = document.createElement('button')
  eraser.className = 'pe-swatch pe-eraser'
  eraser.textContent = '🧽'
  eraser.title = '橡皮擦'
  eraser.addEventListener('click', () => {
    tool = 'eraser'
    paletteEl.querySelectorAll('.pe-swatch').forEach((s) => s.classList.remove('active'))
    eraser.classList.add('active')
  })
  paletteEl.appendChild(eraser)

  sizeSel.addEventListener('change', () => {
    n = Number(sizeSel.value)
    grid = new Array(n * n).fill(null)
    drawGrid()
  })

  overlay.querySelector('.pe-clear').addEventListener('click', () => {
    grid = new Array(n * n).fill(null)
    drawGrid()
  })

  overlay.querySelector('.pe-save').addEventListener('click', async () => {
    const name = nameInput.value.trim() || '我的畫'
    const off = document.createElement('canvas')
    off.width = n
    off.height = n
    const octx = off.getContext('2d')
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const c = grid[y * n + x]
        if (c) {
          octx.fillStyle = c
          octx.fillRect(x, y, 1, 1)
        }
      }
    }
    const dataUrl = off.toDataURL('image/png')
    const ok = await addUploadedAsset(name + '.png', dataUrl)
    overlay.remove()
    if (onSaved) onSaved()
    if (!ok) {
      alert('素材庫滿了，存不進去（瀏覽器空間不夠）')
    }
  })

  overlay.querySelector('.pe-close').addEventListener('click', () => overlay.remove())
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove()
  })

  drawGrid()
}
