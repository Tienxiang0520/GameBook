// src/game.js — 遊戲世界（第 6 步：背景/角色/文字 + Canvas 渲染）
// 所有 Python 指令操作的「世界」都住在這裡。

const SPRITE_COLORS = ['#ef5350', '#42a5f5', '#ffca28', '#66bb6a', '#ab47bc', '#ff7043']
const NAMED_TINTS = {
  '紅色': '#ef5350', '橘色': '#ff9800', '黃色': '#fdd835', '綠色': '#43a047',
  '藍色': '#1e88e5', '紫色': '#8e24aa', '黑色': '#263238', '白色': '#ffffff',
}

const CONTROL_KEY_MAP = {
  '→': 'ArrowRight', '←': 'ArrowLeft', '↑': 'ArrowUp', '↓': 'ArrowDown',
  right: 'ArrowRight', left: 'ArrowLeft', up: 'ArrowUp', down: 'ArrowDown',
  space: ' ', '空白': ' ', '空白鍵': ' ',
}

function normalizeControlKey(value, fallback) {
  const key = String(value ?? '').trim()
  if (!key) return fallback
  const mapped = CONTROL_KEY_MAP[key] ?? CONTROL_KEY_MAP[key.toLowerCase()]
  return mapped ?? (key.length === 1 ? key.toLowerCase() : key)
}

function normalizeTint(color) {
  const value = String(color ?? '').trim()
  if (!value || value === '原色') return null
  return NAMED_TINTS[value] || value
}

function contrastColor(color, light = '#ffffff', dark = '#263238') {
  const match = String(color || '').match(/^#([0-9a-f]{6})$/i)
  if (!match) return light
  const value = Number.parseInt(match[1], 16)
  const r = value >> 16
  const g = (value >> 8) & 255
  const b = value & 255
  return (r * 299 + g * 587 + b * 114) / 1000 > 165 ? dark : light
}

function controlSpeed(value, fallback = 180) {
  const raw = value && typeof value === 'object'
    ? (value.速度 ?? value.speed ?? fallback)
    : (value ?? fallback)
  const speed = Number(raw)
  return Number.isFinite(speed) ? Math.max(0, Math.min(1000, speed)) : fallback
}

function movementSpeed(value, fallback = 200) {
  const raw = value && typeof value === 'object'
    ? (value.速度 ?? value.speed ?? fallback)
    : (value ?? fallback)
  const speed = Number(raw)
  return Number.isFinite(speed) ? Math.max(1, Math.min(1000, speed)) : fallback
}

export class GameWorld {
  constructor(canvas) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
    this.clear()
  }

  // 重設整個世界（每次按 ▶ 前呼叫）
  clear() {
    this.sprites = new Set()          // 改為 Set，支援同名角色共存
    this.background = { color: '#c8e6c9' } // 預設草地綠
    this.texts = []
    this.uiElements = []
    this.movementQueue = []
    this.activeMovement = null
    this.collisionDeleteRules = []
    this.hud = {
      score: null,
      lives: null,
      timer: null,
      gameOver: null,
    }
    this.restartButtonBounds = null
    this.focusedInput = null
    this.eventListeners = {
      collisions: [],
      clicks: [],
      keyPresses: [],
      timerEnd: null,
      zeroLives: null,
    }
  }

  setBackgroundColor(color) {
    this.background = { color }
  }

  setBackgroundImage(img) {
    this.background = { image: img }
  }

  // 建立角色；還沒接素材前用色塊佔位
  addSprite(name, image, x, y, size = 32) {
    const world = this
    const sprite = {
      name,
      image: image || null,
      x,
      y,
      w: size,
      h: size,
      color: SPRITE_COLORS[this.sprites.size % SPRITE_COLORS.length],
      visible: true,
      sceneMeta: null,
      tintColor: null,
      tintCache: null,
      clickPending: false,
      arrowControlSpeed: 0,
      controlKeys: null,
      controlBounceX: 1,
      controlBounceY: 1,
      controlVelocityX: 0,
      controlVelocityY: 0,
      lastControlInputX: 0,
      lastControlInputY: 0,
      velocityX: 0,
      velocityY: 0,
      stayOnScreen: false,
      bounceOnEdge: false,
    }

    // ── 角色方法（第 8 步）────────────────────
    // 用 closure 綁定 sprite，Pyodide 的 JSProxy 呼叫時沒有 this 問題
    sprite.往右 = (步數 = 10, 速度 = 200) => { world.queueMovement(sprite, Number(步數) || 0, 0, 速度) }
    sprite.往左 = (步數 = 10, 速度 = 200) => { world.queueMovement(sprite, -(Number(步數) || 0), 0, 速度) }
    sprite.往上 = (步數 = 10, 速度 = 200) => { world.queueMovement(sprite, 0, -(Number(步數) || 0), 速度) }
    sprite.往下 = (步數 = 10, 速度 = 200) => { world.queueMovement(sprite, 0, Number(步數) || 0, 速度) }
    sprite.使用方向鍵 = (速度 = 180) => {
      sprite.arrowControlSpeed = controlSpeed(速度)
      sprite.controlKeys = { left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown' }
      sprite.controlBounceX = 1
      sprite.controlBounceY = 1
    }
    sprite.使用按鍵 = (左 = 'a', 右 = 'd', 上 = 'w', 下 = 's', 速度 = 180) => {
      sprite.arrowControlSpeed = controlSpeed(速度)
      sprite.controlKeys = {
        left: normalizeControlKey(左, 'a'),
        right: normalizeControlKey(右, 'd'),
        up: normalizeControlKey(上, 'w'),
        down: normalizeControlKey(下, 's'),
      }
      sprite.controlBounceX = 1
      sprite.controlBounceY = 1
    }
    const setContinuousDirection = (x, y, speed = 50) => {
      const value = controlSpeed(speed, 50)
      sprite.velocityX = x * value
      sprite.velocityY = y * value
    }
    sprite.持續往右 = (速度 = 50) => { setContinuousDirection(1, 0, 速度) }
    sprite.持續往左 = (速度 = 50) => { setContinuousDirection(-1, 0, 速度) }
    sprite.持續往上 = (速度 = 50) => { setContinuousDirection(0, -1, 速度) }
    sprite.持續往下 = (速度 = 50) => { setContinuousDirection(0, 1, 速度) }
    sprite.停止移動 = () => { sprite.velocityX = 0; sprite.velocityY = 0 }
    sprite.留在畫面內 = () => { sprite.stayOnScreen = true }
    sprite.碰到邊緣就反彈 = () => { sprite.bounceOnEdge = true }
    sprite.設定位置 = (x, y) => { sprite.x = Number(x); sprite.y = Number(y) }
    sprite.取得X = () => sprite.x
    sprite.取得Y = () => sprite.y
    sprite.隱藏 = () => { sprite.visible = false }
    sprite.出現 = () => { sprite.visible = true }
    sprite.顏色 = (顏色 = '原色') => {
      sprite.tintColor = normalizeTint(顏色)
      sprite.tintCache = null
      world.render()
    }
    sprite.被點擊 = () => {
      const clicked = sprite.clickPending
      sprite.clickPending = false
      return clicked
    }
    sprite.刪除 = () => { world.removeSprite(sprite) }
    const overlaps = (other) => Boolean(
      sprite.visible && other && other !== sprite && other.visible && world.sprites.has(other) &&
      sprite.x < other.x + other.w && sprite.x + sprite.w > other.x &&
      sprite.y < other.y + other.h && sprite.y + sprite.h > other.y
    )
    const findCollision = (other) => {
      if (!sprite.visible) return null
      if (typeof other === 'string') {
        for (const candidate of world.sprites) {
          if (candidate.name === other && overlaps(candidate)) return candidate
        }
        return null
      }
      return overlaps(other) ? other : null
    }
    // 基礎判斷固定回傳布林值；需要取得角色時使用「碰到哪一個」。
    sprite.碰到 = (其他) => Boolean(findCollision(其他))
    // Pyodide 0.28+ 將 JavaScript null 保留為 jsnull；undefined 才會成為 Python None。
    sprite.碰到哪一個 = (名稱) => {
      const collided = typeof 名稱 === 'string' ? findCollision(名稱) : null
      return collided || undefined
    }
    sprite.碰到就刪除 = (其他) => { world.addCollisionDeleteRule(sprite, 其他) }
    sprite.跳 = (高度 = 40) => {
      if (sprite.isJumping) return // 防連跳：還在空中時不能再跳
      sprite.isJumping = true
      // 簡單跳躍：上拋再落下，時間根據跳躍高度按比例（平方根）調整
      const startY = sprite.y
      const start = performance.now()
      const HEIGHT = 高度
      const DURATION = 300 * Math.sqrt(HEIGHT / 40) // 預設 40 高度對應 300ms
      const tick = (now) => {
        const t = Math.min(1, (now - start) / DURATION)
        sprite.y = startY - HEIGHT * Math.sin(Math.PI * t)
        world.render()
        if (t < 1) {
          requestAnimationFrame(tick)
        } else {
          sprite.y = startY // 確實回到原本的高度
          sprite.isJumping = false // 解除跳躍狀態
        }
      }
      requestAnimationFrame(tick)
    }

    sprite.說 = (內容, 秒數 = null) => {
      const duration = typeof 秒數 === 'object' && 秒數 !== null
        ? (秒數.秒數 ?? 秒數.seconds ?? null)
        : 秒數
      if (duration != null) {
        const num = Number(duration)
        if (!Number.isFinite(num) || num < 0) {
          throw new Error('說() 的秒數必須是 0 或正數，例如：貓.說("你好！", 秒數=2)')
        }
        sprite.speech = { text: String(內容 ?? ''), remaining: num }
      } else {
        sprite.speech = { text: String(內容 ?? ''), remaining: null }
      }
      world.render()
    }
    sprite.停止說話 = () => {
      sprite.speech = null
      world.render()
    }
    sprite.碰到時 = (target, callback) => {
      world.onCollision(sprite, target, callback)
    }
    sprite.點擊時 = (callback) => {
      world.onClick(sprite, callback)
    }

    // 英文指令別名：教學可切換成英文，功能與中文完全相同。
    Object.assign(sprite, {
      move_right: sprite.往右, move_left: sprite.往左, move_up: sprite.往上, move_down: sprite.往下,
      use_arrow_keys: sprite.使用方向鍵, use_keys: sprite.使用按鍵,
      keep_moving_right: sprite.持續往右, keep_moving_left: sprite.持續往左,
      keep_moving_up: sprite.持續往上, keep_moving_down: sprite.持續往下,
      stop_moving: sprite.停止移動,
      stay_on_screen: sprite.留在畫面內, bounce_on_edge: sprite.碰到邊緣就反彈,
      set_position: sprite.設定位置, get_x: sprite.取得X, get_y: sprite.取得Y,
      hide: sprite.隱藏, show: sprite.出現, set_color: sprite.顏色,
      clicked: sprite.被點擊, delete: sprite.刪除,
      collides: sprite.碰到, collided_with: sprite.碰到哪一個,
      delete_on_collision: sprite.碰到就刪除, jump: sprite.跳,
      say: sprite.說, stop_saying: sprite.停止說話,
      on_collision: sprite.碰到時, on_click: sprite.點擊時,
    })

    this.sprites.add(sprite)
    return sprite
  }

  queueMovement(sprite, dx, dy, speed = 200) {
    if (!sprite || (!dx && !dy)) return
    this.movementQueue.push({ type: 'move', sprite, dx, dy, speed: movementSpeed(speed) })
  }

  queueWait(seconds) {
    const duration = Number(seconds)
    if (!Number.isFinite(duration) || duration < 0) {
      throw new Error('等待() 的秒數必須是 0 或正數，例如：等待(0.5)')
    }
    if (duration === 0) return
    this.movementQueue.push({ type: 'wait', duration })
  }

  updateMovementQueue(seconds) {
    let remainingTime = Math.max(0, Math.min(0.1, Number(seconds) || 0))
    while (remainingTime > 0) {
      if (!this.activeMovement) {
        const next = this.movementQueue.shift()
        if (!next) return
        if (next.type === 'wait') {
          this.activeMovement = { ...next, remaining: next.duration }
          continue
        }
        let targetX = next.sprite.x + next.dx
        let targetY = next.sprite.y + next.dy
        if (next.sprite.stayOnScreen) {
          const maxX = Math.max(0, this.canvas.width - next.sprite.w)
          const maxY = Math.max(0, this.canvas.height - next.sprite.h)
          targetX = Math.max(0, Math.min(maxX, targetX))
          targetY = Math.max(0, Math.min(maxY, targetY))
        }
        const dx = targetX - next.sprite.x
        const dy = targetY - next.sprite.y
        const distance = Math.hypot(dx, dy)
        this.activeMovement = {
          ...next,
          startX: next.sprite.x,
          startY: next.sprite.y,
          targetX,
          targetY,
          dx,
          dy,
          distance,
          travelled: 0,
        }
      }

      const action = this.activeMovement
      if (action.type === 'wait') {
        const elapsed = Math.min(remainingTime, action.remaining)
        action.remaining -= elapsed
        remainingTime -= elapsed
        if (action.remaining <= Number.EPSILON) this.activeMovement = null
        continue
      }
      if (!this.sprites.has(action.sprite)) {
        this.activeMovement = null
        continue
      }
      const distanceLeft = action.distance - action.travelled
      const possibleDistance = action.speed * remainingTime
      if (possibleDistance >= distanceLeft) {
        action.sprite.x = action.targetX
        action.sprite.y = action.targetY
        remainingTime -= distanceLeft / action.speed
        this.activeMovement = null
        continue
      }
      action.travelled += possibleDistance
      const progress = action.travelled / action.distance
      action.sprite.x = action.startX + action.dx * progress
      action.sprite.y = action.startY + action.dy * progress
      remainingTime = 0
    }
  }

  clearMovementQueue() {
    this.movementQueue = []
    this.activeMovement = null
  }

  movementState() {
    const action = this.activeMovement
    return {
      active: action ? (action.type === 'wait' ? 'wait' : action.sprite.name) : null,
      queued: this.movementQueue.length,
      waitRemaining: action?.type === 'wait' ? action.remaining : 0,
    }
  }

  hasPendingMovement() {
    return Boolean(this.activeMovement || this.movementQueue.length)
  }

  hasPendingMovementFor(sprite) {
    return this.activeMovement?.sprite === sprite
      || this.movementQueue.some((action) => action.sprite === sprite)
  }

  isWaiting() {
    return this.activeMovement?.type === 'wait'
  }

  updateAutonomousMovement(seconds) {
    const dt = Math.max(0, Math.min(0.1, Number(seconds) || 0))
    if (!dt) return
    for (const sprite of this.sprites) {
      if (!sprite.visible || this.isWaiting() || this.hasPendingMovementFor(sprite)) continue
      sprite.x += (sprite.velocityX || 0) * dt
      sprite.y += (sprite.velocityY || 0) * dt
    }
  }

  updateBoundaries() {
    for (const sprite of this.sprites) {
      if (!sprite.stayOnScreen && !sprite.bounceOnEdge) continue
      const maxX = Math.max(0, this.canvas.width - sprite.w)
      const maxY = Math.max(0, this.canvas.height - sprite.h)
      if (sprite.x < 0) {
        sprite.x = 0
        if (sprite.bounceOnEdge && sprite.velocityX < 0) sprite.velocityX *= -1
        if (sprite.bounceOnEdge && sprite.controlVelocityX < 0) sprite.controlBounceX *= -1
      } else if (sprite.x > maxX) {
        sprite.x = maxX
        if (sprite.bounceOnEdge && sprite.velocityX > 0) sprite.velocityX *= -1
        if (sprite.bounceOnEdge && sprite.controlVelocityX > 0) sprite.controlBounceX *= -1
      }
      if (sprite.y < 0) {
        sprite.y = 0
        if (sprite.bounceOnEdge && sprite.velocityY < 0) sprite.velocityY *= -1
        if (sprite.bounceOnEdge && sprite.controlVelocityY < 0) sprite.controlBounceY *= -1
      } else if (sprite.y > maxY) {
        sprite.y = maxY
        if (sprite.bounceOnEdge && sprite.velocityY > 0) sprite.velocityY *= -1
        if (sprite.bounceOnEdge && sprite.controlVelocityY > 0) sprite.controlBounceY *= -1
      }
    }
  }

  updatePlayerControls(pressedKeys, seconds) {
    if (this.focusedInput) {
      for (const sprite of this.sprites) {
        sprite.controlVelocityX = 0
        sprite.controlVelocityY = 0
      }
      return
    }
    const dt = Math.max(0, Math.min(0.1, Number(seconds) || 0))
    if (!dt) return
    for (const sprite of this.sprites) {
      const speed = sprite.arrowControlSpeed || 0
      if (!speed || !sprite.visible || this.isWaiting() || this.hasPendingMovementFor(sprite)) {
        sprite.controlVelocityX = 0
        sprite.controlVelocityY = 0
        continue
      }
      const keys = sprite.controlKeys || { left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown' }
      const inputX = Number(pressedKeys.has(keys.right)) - Number(pressedKeys.has(keys.left))
      const inputY = Number(pressedKeys.has(keys.down)) - Number(pressedKeys.has(keys.up))

      if (!inputX || (sprite.lastControlInputX && inputX !== sprite.lastControlInputX)) sprite.controlBounceX = 1
      if (!inputY || (sprite.lastControlInputY && inputY !== sprite.lastControlInputY)) sprite.controlBounceY = 1
      sprite.lastControlInputX = inputX
      sprite.lastControlInputY = inputY
      sprite.controlVelocityX = inputX * speed * sprite.controlBounceX
      sprite.controlVelocityY = inputY * speed * sprite.controlBounceY
      sprite.x += sprite.controlVelocityX * dt
      sprite.y += sprite.controlVelocityY * dt
    }
  }

  addCollisionDeleteRule(source, target) {
    if (!source || target == null) return
    const normalizedTarget = typeof target === 'string' ? target.trim() : target
    if (!normalizedTarget || normalizedTarget === source) return
    const duplicate = this.collisionDeleteRules.some((rule) => (
      rule.source === source && rule.target === normalizedTarget
    ))
    if (!duplicate) this.collisionDeleteRules.push({ source, target: normalizedTarget })
  }

  updateCollisionDeleteRules() {
    for (let index = this.collisionDeleteRules.length - 1; index >= 0; index--) {
      const rule = this.collisionDeleteRules[index]
      if (!this.sprites.has(rule.source)) {
        this.collisionDeleteRules.splice(index, 1)
        continue
      }

      if (typeof rule.target === 'string') {
        const collided = rule.source.碰到哪一個(rule.target)
        if (collided) this.removeSprite(collided)
        continue
      }

      if (!this.sprites.has(rule.target)) {
        this.collisionDeleteRules.splice(index, 1)
        continue
      }
      if (rule.source.碰到(rule.target)) {
        this.removeSprite(rule.target)
        this.collisionDeleteRules.splice(index, 1)
      }
    }
  }

  updateSpeech(seconds) {
    const dt = Math.max(0, Number(seconds) || 0)
    if (!dt) return
    let changed = false
    for (const sprite of this.sprites) {
      if (!sprite.speech || sprite.speech.remaining == null) continue
      sprite.speech.remaining -= dt
      if (sprite.speech.remaining <= 0) {
        sprite.speech = null
        changed = true
      }
    }
    if (changed) this.render()
  }

  setScore(value) {
    const val = Number(value)
    if (!Number.isFinite(val)) {
      throw new Error('設定分數() 的數值必須是整數，例如：設定分數(0)')
    }
    this.hud.score = Math.trunc(val)
    this.render()
  }

  addScore(points = 1) {
    const val = Number(points)
    if (!Number.isFinite(val)) {
      throw new Error('加分() 的數值必須是整數，例如：加分(1)')
    }
    if (this.hud.score == null) this.hud.score = 0
    this.hud.score += Math.trunc(val)
    this.render()
  }

  getScore() {
    return this.hud.score ?? 0
  }

  setLives(count) {
    const val = Number(count)
    if (!Number.isFinite(val) || val < 0) {
      throw new Error('設定生命() 的數量必須是 0 或正整數，例如：設定生命(3)')
    }
    this.hud.lives = Math.trunc(val)
    this.render()
    if (this.hud.lives <= 0) {
      if (this.eventListeners.zeroLives) {
        this.invokeCallback(this.eventListeners.zeroLives)
      } else {
        this.setGameOver('遊戲結束！', false)
      }
    }
  }

  loseLife(count = 1) {
    const val = Number(count)
    if (!Number.isFinite(val) || val < 0) {
      throw new Error('扣生命() 的數量必須是 0 或正整數，例如：扣生命(1)')
    }
    if (this.hud.lives == null) this.hud.lives = 3
    this.hud.lives = Math.max(0, this.hud.lives - Math.trunc(val))
    this.render()
    if (this.hud.lives <= 0) {
      if (this.eventListeners.zeroLives) {
        this.invokeCallback(this.eventListeners.zeroLives)
      } else {
        this.setGameOver('遊戲結束！', false)
      }
    }
  }

  getLives() {
    return this.hud.lives ?? 0
  }

  startTimer(seconds) {
    const val = Number(seconds)
    if (!Number.isFinite(val) || val <= 0) {
      throw new Error('開始倒數() 的秒數必須大於 0，例如：開始倒數(30)')
    }
    this.hud.timer = val
    this.render()
  }

  setGameOver(message = '遊戲結束！', success = true) {
    this.hud.gameOver = {
      message: String(message ?? (success ? '過關！' : '遊戲結束！')),
      success: Boolean(success),
    }
    this.clearMovementQueue()
    for (const sprite of this.sprites) {
      sprite.velocityX = 0
      sprite.velocityY = 0
      sprite.controlVelocityX = 0
      sprite.controlVelocityY = 0
    }
    this.render()
  }

  isGameOver() {
    return Boolean(this.hud.gameOver)
  }

  updateHud(seconds) {
    if (this.hud.gameOver) return
    const dt = Math.max(0, Number(seconds) || 0)
    if (!dt) return
    if (this.hud.timer != null && this.hud.timer > 0) {
      this.hud.timer = Math.max(0, this.hud.timer - dt)
      if (this.hud.timer === 0) {
        if (this.eventListeners.timerEnd) {
          this.invokeCallback(this.eventListeners.timerEnd)
        } else {
          this.setGameOver('時間到！', false)
        }
      } else {
        this.render()
      }
    }
  }

  onCollision(source, target, callback) {
    if (!source || !callback) return
    this.eventListeners.collisions.push({
      source,
      target,
      callback,
      isColliding: false,
    })
  }

  onClick(target, callback) {
    if (!target || !callback) return
    this.eventListeners.clicks.push({
      target,
      callback,
    })
  }

  onKeyPress(key, callback) {
    if (!key || !callback) return
    const normalized = normalizeControlKey(key, key)
    this.eventListeners.keyPresses.push({
      key: normalized,
      rawKey: String(key).trim(),
      callback,
      wasPressed: false,
    })
  }

  onTimerEnd(callback) {
    this.eventListeners.timerEnd = callback
  }

  onZeroLives(callback) {
    this.eventListeners.zeroLives = callback
  }

  updateEventCollisions() {
    for (const rule of this.eventListeners.collisions) {
      if (!this.sprites.has(rule.source) || !rule.source.visible) {
        rule.isColliding = false
        continue
      }
      let hitTarget = null
      if (typeof rule.target === 'string') {
        for (const s of this.sprites) {
          if (s !== rule.source && s.visible && s.name === rule.target && this.hit(rule.source, s)) {
            hitTarget = s
            break
          }
        }
      } else if (rule.target && this.sprites.has(rule.target) && rule.target.visible) {
        if (this.hit(rule.source, rule.target)) {
          hitTarget = rule.target
        }
      }

      if (hitTarget) {
        if (!rule.isColliding) {
          rule.isColliding = true
          this.invokeCallback(rule.callback, hitTarget)
        }
      } else {
        rule.isColliding = false
      }
    }
  }

  updateEventKeys(pressedKeys) {
    if (!pressedKeys || this.focusedInput) return
    for (const rule of this.eventListeners.keyPresses) {
      const isDown = pressedKeys.has(rule.key) || pressedKeys.has(rule.rawKey)
      if (isDown) {
        if (!rule.wasPressed) {
          rule.wasPressed = true
          this.invokeCallback(rule.callback)
        }
      } else {
        rule.wasPressed = false
      }
    }
  }

  invokeCallback(fn, ...args) {
    if (fn == null) return
    try {
      if (typeof fn === 'number' || typeof fn === 'string') {
        if (typeof this.onTriggerCallback === 'function') {
          return this.onTriggerCallback(fn, ...args)
        }
      }
      if (typeof fn === 'function') {
        return fn(...args)
      }
      if (typeof fn.call === 'function' || typeof fn.apply === 'function' || typeof fn === 'object') {
        try {
          return fn(...args)
        } catch (err) {
          if (/takes 0 positional arguments/.test(String(err))) {
            return fn()
          }
          throw err
        }
      }
    } catch (err) {
      if (typeof this.onError === 'function') {
        this.onError(err)
      } else {
        throw err
      }
    }
  }

  hudState() {
    return {
      score: this.hud.score,
      lives: this.hud.lives,
      timer: this.hud.timer != null ? Math.ceil(this.hud.timer) : null,
      gameOver: this.hud.gameOver ? { ...this.hud.gameOver } : null,
    }
  }

  getSprite(name) {
    // 回傳第一個找到的同名角色（向下相容舊 API 或供參考）
    for (const s of this.sprites) {
      if (s.name === name) return s
    }
    return null
  }

  removeSprite(target) {
    if (typeof target === 'string') {
      // 如果傳字串，刪除畫面上所有該名字的角色
      for (const s of this.sprites) {
        if (s.name === target) this.sprites.delete(s)
      }
    } else if (target && typeof target === 'object') {
      // 刪除指定的單一角色物件
      this.sprites.delete(target)
    }
  }

  addText(text, x = null, y = null, size = null, color = null, dedupe = true) {
    const world = this
    const textItem = {
      text: String(text),
      x: x == null ? this.canvas.width / 2 : Number(x),
      y: y == null ? 60 : Number(y),
      size: size == null ? 24 : Math.max(12, Math.min(120, Number(size))),
      color: normalizeTint(color) || '#333333',
      visible: true,
      sceneMeta: null,
    }
    textItem.設定位置 = (新X, 新Y) => { textItem.x = Number(新X); textItem.y = Number(新Y) }
    textItem.設定大小 = (新大小) => { textItem.size = Math.max(12, Math.min(120, Number(新大小))) }
    textItem.顏色 = (新顏色 = '黑色') => { textItem.color = normalizeTint(新顏色) || '#333333'; world.render() }
    textItem.取得內容 = () => textItem.text
    textItem.設定內容 = (新內容) => { textItem.text = String(新內容); world.render() }
    textItem.隱藏 = () => { textItem.visible = false }
    textItem.出現 = () => { textItem.visible = true }
    textItem.刪除 = () => {
      world.texts = world.texts.filter((item) => item !== textItem)
      world.render()
    }
    Object.assign(textItem, {
      set_position: textItem.設定位置, set_size: textItem.設定大小, set_color: textItem.顏色,
      get_text: textItem.取得內容, set_text: textItem.設定內容,
      hide: textItem.隱藏, show: textItem.出現, delete: textItem.刪除,
    })

    // 同一句話連續出現時原地更新，避免每幀疊加（例如碰到時的提示文字）
    const last = this.texts[this.texts.length - 1]
    if (dedupe && last && last.text === textItem.text) {
      Object.assign(last, {
        x: textItem.x,
        y: textItem.y,
        size: textItem.size,
        color: textItem.color,
      })
      return last
    }
    this.texts.push(textItem)
    return textItem
  }

  addUiElement(type, label, x = null, y = null, width = null, height = null) {
    const world = this
    const isButton = type === 'button'
    const item = {
      type,
      label: String(label ?? ''),
      x: x == null ? 220 : Number(x),
      y: y == null ? (isButton ? 220 : 160) : Number(y),
      w: Math.max(80, Number(width ?? (isButton ? 180 : 220))),
      h: Math.max(36, Number(height ?? (isButton ? 56 : 46))),
      visible: true,
      clickPending: false,
      checked: false,
      value: 60,
      selectedIndex: 0,
      image: null,
      tintColor: null,
      sceneMeta: null,
    }
    item.options = item.label.split(/\s*(?:\/|、|\|)\s*/).filter(Boolean)
    if (type === 'input') {
      item.placeholder = String(label ?? '請輸入文字')
      item.valueText = ''
      item.取得內容 = () => item.valueText
      item.設定內容 = (新內容) => {
        item.valueText = String(新內容 ?? '')
        item.label = item.valueText || item.placeholder
        world.render()
      }
      item.取得焦點 = () => { world.focusInput(item) }
      item.focus = item.取得焦點
    } else {
      item.取得內容 = () => item.label
      item.設定內容 = (新內容) => {
        item.label = String(新內容)
        item.options = item.label.split(/\s*(?:\/|、|\|)\s*/).filter(Boolean)
        world.render()
      }
    }
    item.設定位置 = (新X, 新Y) => { item.x = Number(新X); item.y = Number(新Y) }
    item.設定大小 = (新寬度, 新高度) => {
      item.w = Math.max(80, Number(新寬度))
      item.h = Math.max(36, Number(新高度 ?? 新寬度))
    }
    item.取得數值 = () => item.value
    item.設定數值 = (新數值) => {
      item.value = Math.max(0, Math.min(100, Number(新數值)))
      world.render()
    }
    item.是否勾選 = () => item.checked
    item.設定勾選 = (狀態 = true) => { item.checked = Boolean(狀態); world.render() }
    item.取得選項 = () => item.options[item.selectedIndex] || item.label
    item.顏色 = (顏色 = '原色') => { item.tintColor = normalizeTint(顏色); world.render() }
    item.隱藏 = () => { item.visible = false; world.render() }
    item.出現 = () => { item.visible = true; world.render() }
    item.被點擊 = () => {
      const clicked = item.clickPending
      item.clickPending = false
      return clicked
    }
    item.點擊時 = (callback) => {
      world.onClick(item, callback)
    }
    item.刪除 = () => {
      if (world.focusedInput === item) world.blurInput()
      world.eventListeners.clicks = world.eventListeners.clicks.filter((r) => r.target !== item)
      world.removeUiElement(item)
      world.render()
    }
    Object.assign(item, {
      set_position: item.設定位置, set_size: item.設定大小,
      get_text: item.取得內容, set_text: item.設定內容,
      get_value: item.取得數值, set_value: item.設定數值,
      is_checked: item.是否勾選, set_checked: item.設定勾選, get_selected: item.取得選項,
      set_color: item.顏色, hide: item.隱藏, show: item.出現,
      clicked: item.被點擊, delete: item.刪除,
      focus: item.取得焦點 || (() => {}),
      on_click: item.點擊時,
    })
    this.uiElements.push(item)
    return item
  }

  focusInput(item) {
    if (this.focusedInput === item) return
    this.focusedInput = item
    if (typeof this.onInputFocus === 'function') {
      this.onInputFocus(item)
    }
    this.render()
  }

  blurInput() {
    if (!this.focusedInput) return
    const prev = this.focusedInput
    this.focusedInput = null
    if (typeof this.onInputBlur === 'function') {
      this.onInputBlur(prev)
    }
    this.render()
  }

  removeUiElement(target) {
    this.uiElements = this.uiElements.filter((item) => item !== target)
  }

  // AABB 碰撞（保留向下相容）
  hit(a, b) {
    const s1 = typeof a === 'string' ? this.getSprite(a) : a
    const s2 = typeof b === 'string' ? this.getSprite(b) : b
    if (!s1 || !s2) return false
    return s1.x < s2.x + s2.w && s1.x + s1.w > s2.x &&
           s1.y < s2.y + s2.h && s1.y + s1.h > s2.y
  }

  hitTestAt(x, y) {
    for (let i = this.uiElements.length - 1; i >= 0; i--) {
      const item = this.uiElements[i]
      if (!item.visible) continue
      if (x >= item.x && x <= item.x + item.w && y >= item.y && y <= item.y + item.h) {
        return item
      }
    }
    const sprites = [...this.sprites]
    for (let i = sprites.length - 1; i >= 0; i--) {
      const sprite = sprites[i]
      if (!sprite.visible) continue
      if (x >= sprite.x && x <= sprite.x + sprite.w &&
          y >= sprite.y && y <= sprite.y + sprite.h) {
        return sprite
      }
    }
    return null
  }

  clickAt(x, y) {
    if (this.hud.gameOver && this.restartButtonBounds) {
      const b = this.restartButtonBounds
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
        if (typeof this.onRestart === 'function') {
          this.onRestart()
          return { type: 'restart' }
        }
      }
      return null
    }
    const target = this.hitTestAt(x, y)
    if (target && target.type === 'input') {
      this.focusInput(target)
    } else if (this.focusedInput) {
      this.blurInput()
    }
    if (!target) return null
    target.clickPending = true
    for (const clickRule of this.eventListeners.clicks) {
      if (clickRule.target === target) {
        this.invokeCallback(clickRule.callback, target)
      }
    }
    if (target.type === 'checkbox') target.checked = !target.checked
    if (target.type === 'slider') this.dragUiAt(target, x)
    if (target.type === 'options' && target.options.length) {
      target.selectedIndex = Math.max(0, Math.min(target.options.length - 1, Math.floor((x - target.x) / (target.w / target.options.length))))
    }
    if (target.type === 'list' && target.options.length) {
      target.selectedIndex = (target.selectedIndex + 1) % target.options.length
    }
    this.render()
    return target
  }

  dragUiAt(item, x) {
    if (!item || item.type !== 'slider') return
    item.value = Math.max(0, Math.min(100, (x - item.x - 12) / Math.max(1, item.w - 24) * 100))
    this.render()
  }

  render() {
    const { ctx, canvas } = this
    // 背景
    if (this.background.image) {
      ctx.drawImage(this.background.image, 0, 0, canvas.width, canvas.height)
    } else {
      ctx.fillStyle = this.background.color
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    // 角色
    for (const s of this.sprites) {
      if (!s.visible) continue
      if (s.image) {
        ctx.drawImage(this.spriteImage(s), s.x, s.y, s.w, s.h)
      } else {
        ctx.fillStyle = s.tintColor || s.color
        ctx.fillRect(s.x, s.y, s.w, s.h)
        ctx.strokeStyle = '#333'
        ctx.strokeRect(s.x, s.y, s.w, s.h)
        ctx.fillStyle = '#fff'
        ctx.font = '10px sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText(s.name, s.x + s.w / 2, s.y + s.h / 2 + 3)
      }
    }
    // 角色對話氣泡
    for (const s of this.sprites) {
      if (s.visible && s.speech?.text) {
        this.drawSpeechBubble(s)
      }
    }
    // 面板先畫，讓後加入或重疊的控制項保持可讀。
    for (const item of this.uiElements.filter((entry) => entry.type === 'panel')) {
      if (item.visible) this.drawPanel(item)
    }
    for (const item of this.uiElements.filter((entry) => entry.type !== 'panel')) {
      if (!item.visible) continue
      const drawers = {
        button: () => this.drawBuiltInButton(item),
        input: () => this.drawSimpleInput(item),
        image: () => this.drawUiImage(item),
        checkbox: () => this.drawCheckbox(item),
        slider: () => this.drawSlider(item),
        progress: () => this.drawProgress(item),
        dialog: () => this.drawDialog(item),
        options: () => this.drawOptions(item),
        list: () => this.drawList(item),
        toast: () => this.drawToast(item),
      }
      ;(drawers[item.type] || (() => this.drawSimpleInput(item)))()
    }
    // 文字
    ctx.textAlign = 'center'
    for (const t of this.texts) {
      if (!t.visible) continue
      ctx.fillStyle = t.color || '#333333'
      ctx.font = `${t.size || 24}px "Microsoft JhengHei", sans-serif`
      ctx.fillText(t.text, t.x, t.y)
    }
    // 遊戲狀態 HUD（分數、倒數、生命、遊戲結束）
    this.drawHud(ctx, canvas)
  }

  roundedRectPath(ctx, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2)
    ctx.beginPath()
    ctx.moveTo(x + r, y)
    ctx.lineTo(x + width - r, y)
    ctx.quadraticCurveTo(x + width, y, x + width, y + r)
    ctx.lineTo(x + width, y + height - r)
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
    ctx.lineTo(x + r, y + height)
    ctx.quadraticCurveTo(x, y + height, x, y + height - r)
    ctx.lineTo(x, y + r)
    ctx.quadraticCurveTo(x, y, x + r, y)
    ctx.closePath()
  }

  drawSpeechBubble(sprite) {
    const { ctx, canvas } = this
    const text = String(sprite.speech?.text ?? '')
    if (!text) return
    ctx.save()
    ctx.font = 'bold 14px "Microsoft JhengHei", sans-serif'
    const metrics = ctx.measureText(text)
    const textWidth = metrics.width
    const paddingX = 10
    const paddingY = 6
    const bubbleW = Math.max(36, textWidth + paddingX * 2)
    const bubbleH = 26
    const tailH = 6
    const tailW = 8

    let bubbleX = sprite.x + (sprite.w / 2) - (bubbleW / 2)
    bubbleX = Math.max(4, Math.min(canvas.width - bubbleW - 4, bubbleX))

    let bubbleY = sprite.y - bubbleH - tailH - 2
    let isAbove = true
    if (bubbleY < 4) {
      bubbleY = sprite.y + sprite.h + tailH + 2
      isAbove = false
    }

    const radius = 8
    ctx.fillStyle = '#ffffff'
    ctx.strokeStyle = '#333333'
    ctx.lineWidth = 1.5

    const r = Math.min(radius, bubbleW / 2, bubbleH / 2)
    ctx.beginPath()
    ctx.moveTo(bubbleX + r, bubbleY)
    ctx.lineTo(bubbleX + bubbleW - r, bubbleY)
    ctx.quadraticCurveTo(bubbleX + bubbleW, bubbleY, bubbleX + bubbleW, bubbleY + r)
    ctx.lineTo(bubbleX + bubbleW, bubbleY + bubbleH - r)
    ctx.quadraticCurveTo(bubbleX + bubbleW, bubbleY + bubbleH, bubbleX + bubbleW - r, bubbleY + bubbleH)
    ctx.lineTo(bubbleX + r, bubbleY + bubbleH)
    ctx.quadraticCurveTo(bubbleX, bubbleY + bubbleH, bubbleX, bubbleY + bubbleH - r)
    ctx.lineTo(bubbleX, bubbleY + r)
    ctx.quadraticCurveTo(bubbleX, bubbleY, bubbleX + r, bubbleY)
    ctx.closePath()
    ctx.fill()
    ctx.stroke()

    const spriteCenterX = sprite.x + sprite.w / 2
    const tailCenterX = Math.max(bubbleX + 8, Math.min(bubbleX + bubbleW - 8, spriteCenterX))
    ctx.beginPath()
    if (isAbove) {
      ctx.moveTo(tailCenterX - tailW / 2, bubbleY + bubbleH)
      ctx.lineTo(tailCenterX, bubbleY + bubbleH + tailH)
      ctx.lineTo(tailCenterX + tailW / 2, bubbleY + bubbleH)
    } else {
      ctx.moveTo(tailCenterX - tailW / 2, bubbleY)
      ctx.lineTo(tailCenterX, bubbleY - tailH)
      ctx.lineTo(tailCenterX + tailW / 2, bubbleY)
    }
    ctx.closePath()
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.strokeStyle = '#333333'
    ctx.lineWidth = 1.5
    ctx.stroke()

    ctx.fillStyle = '#ffffff'
    if (isAbove) {
      ctx.fillRect(tailCenterX - tailW / 2 + 1, bubbleY + bubbleH - 1, tailW - 2, 2)
    } else {
      ctx.fillRect(tailCenterX - tailW / 2 + 1, bubbleY - 1, tailW - 2, 2)
    }

    ctx.fillStyle = '#222222'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, bubbleX + bubbleW / 2, bubbleY + bubbleH / 2 + 1)

    ctx.restore()
  }

  drawHud(ctx, canvas) {
    if (!ctx || !canvas) return
    const { score, lives, timer, gameOver } = this.hud
    ctx.save()

    // 1. 分數（左上角）
    if (score != null) {
      const scoreText = `🏆 分數: ${score}`
      ctx.font = 'bold 15px "Microsoft JhengHei", sans-serif'
      const w = ctx.measureText(scoreText).width + 20
      const h = 32
      this.roundedRectPath(ctx, 16, 12, w, h, 8)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)'
      ctx.fill()
      ctx.strokeStyle = '#e0e0e0'
      ctx.lineWidth = 1.5
      ctx.stroke()

      ctx.fillStyle = '#2e7d32'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.fillText(scoreText, 26, 12 + h / 2)
    }

    // 2. 倒數計時（正上方）
    if (timer != null) {
      const secondsLeft = Math.ceil(timer)
      const timerText = `⏱️ ${secondsLeft} 秒`
      ctx.font = 'bold 15px "Microsoft JhengHei", sans-serif'
      const w = ctx.measureText(timerText).width + 20
      const h = 32
      const x = canvas.width / 2 - w / 2
      this.roundedRectPath(ctx, x, 12, w, h, 8)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)'
      ctx.fill()
      ctx.strokeStyle = secondsLeft <= 5 ? '#ef5350' : '#e0e0e0'
      ctx.lineWidth = 1.5
      ctx.stroke()

      ctx.fillStyle = secondsLeft <= 5 ? '#c62828' : '#e65100'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(timerText, canvas.width / 2, 12 + h / 2)
    }

    // 3. 生命（右上角）
    if (lives != null) {
      const livesText = `❤️ × ${lives}`
      ctx.font = 'bold 15px "Microsoft JhengHei", sans-serif'
      const w = ctx.measureText(livesText).width + 20
      const h = 32
      const x = canvas.width - w - 16
      this.roundedRectPath(ctx, x, 12, w, h, 8)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)'
      ctx.fill()
      ctx.strokeStyle = '#e0e0e0'
      ctx.lineWidth = 1.5
      ctx.stroke()

      ctx.fillStyle = '#c2185b'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(livesText, x + w / 2, 12 + h / 2)
    }

    // 4. 遊戲結束畫面
    if (gameOver) {
      this.drawGameOverModal(ctx, canvas, gameOver)
    }
    ctx.restore()
  }

  drawGameOverModal(ctx, canvas, gameOver) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)'
    ctx.fillRect(0, 0, canvas.width, canvas.height)

    const cardW = 340
    const cardH = this.hud.score != null ? 210 : 180
    const cardX = canvas.width / 2 - cardW / 2
    const cardY = canvas.height / 2 - cardH / 2

    this.roundedRectPath(ctx, cardX, cardY, cardW, cardH, 16)
    ctx.fillStyle = '#ffffff'
    ctx.fill()
    ctx.strokeStyle = gameOver.success ? '#43a047' : '#e53935'
    ctx.lineWidth = 3.5
    ctx.stroke()

    const icon = gameOver.success ? '🎉' : '💥'
    ctx.fillStyle = gameOver.success ? '#2e7d32' : '#c62828'
    ctx.font = 'bold 24px "Microsoft JhengHei", sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(`${icon} ${gameOver.message}`, canvas.width / 2, cardY + 45)

    let btnY = cardY + 110
    if (this.hud.score != null) {
      ctx.fillStyle = '#555555'
      ctx.font = '16px "Microsoft JhengHei", sans-serif'
      ctx.fillText(`最終分數：${this.hud.score}`, canvas.width / 2, cardY + 85)
      btnY = cardY + 140
    }

    const btnW = 160
    const btnH = 42
    const btnX = canvas.width / 2 - btnW / 2
    this.restartButtonBounds = { x: btnX, y: btnY, w: btnW, h: btnH }

    this.roundedRectPath(ctx, btnX, btnY, btnW, btnH, 21)
    ctx.fillStyle = '#ff9800'
    ctx.fill()
    ctx.strokeStyle = '#f57c00'
    ctx.lineWidth = 1.5
    ctx.stroke()

    ctx.fillStyle = '#ffffff'
    ctx.font = 'bold 16px "Microsoft JhengHei", sans-serif'
    ctx.fillText('🔄 重新開始', canvas.width / 2, btnY + btnH / 2 + 1)
  }

  drawBuiltInButton(item) {
    const { ctx } = this
    ctx.save()
    const radius = Math.max(7, Math.min(16, item.h * 0.24))
    this.roundedRectPath(ctx, item.x, item.y, item.w, item.h, radius)
    const color = item.tintColor || '#ff9800'
    ctx.fillStyle = color
    ctx.fill()
    ctx.strokeStyle = item.tintColor || '#e67800'
    ctx.lineWidth = Math.max(2, Math.min(4, item.h * 0.07))
    ctx.stroke()

    // 上緣淡淡的亮面，縮放時仍保持乾淨。
    this.roundedRectPath(ctx, item.x + 4, item.y + 4, Math.max(1, item.w - 8), Math.max(1, item.h * 0.34), Math.max(4, radius - 4))
    ctx.fillStyle = 'rgba(255, 255, 255, 0.2)'
    ctx.fill()

    ctx.fillStyle = contrastColor(color)
    ctx.font = `bold ${Math.max(14, Math.min(26, item.h * 0.38))}px "Microsoft JhengHei", sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(item.label, item.x + item.w / 2, item.y + item.h / 2 + 1)
    ctx.restore()
  }

  drawSimpleInput(item) {
    const { ctx } = this
    ctx.save()
    const isFocused = this.focusedInput === item
    const radius = 8

    // Background
    this.roundedRectPath(ctx, item.x, item.y, item.w, item.h, radius)
    ctx.fillStyle = item.tintColor || '#ffffff'
    ctx.fill()

    // Border
    ctx.strokeStyle = isFocused ? '#2196f3' : (item.tintColor || '#cfd8dc')
    ctx.lineWidth = isFocused ? 2.5 : 1.5
    ctx.stroke()

    // Focus glow ring
    if (isFocused) {
      this.roundedRectPath(ctx, item.x - 2, item.y - 2, item.w + 4, item.h + 4, radius + 2)
      ctx.strokeStyle = 'rgba(33, 150, 243, 0.35)'
      ctx.lineWidth = 3
      ctx.stroke()
    }

    // Text & Cursor
    const fontSize = Math.max(14, Math.min(22, item.h * 0.4))
    ctx.font = `${fontSize}px "Microsoft JhengHei", sans-serif`
    ctx.textBaseline = 'middle'

    const displayText = item.valueText != null && item.valueText !== '' ? item.valueText : ''
    const showPlaceholder = !displayText && !isFocused
    const textToShow = showPlaceholder ? (item.placeholder || item.label || '') : displayText

    // Clipping area for input text
    const paddingX = 12
    const clipX = item.x + paddingX
    const clipY = item.y + 4
    const clipW = item.w - paddingX * 2
    const clipH = item.h - 8

    ctx.save()
    ctx.beginPath()
    ctx.rect(clipX, clipY, clipW, clipH)
    ctx.clip()

    const textWidth = ctx.measureText(textToShow).width
    let textX = clipX
    if (textWidth > clipW) {
      textX = clipX + clipW - textWidth
    }

    ctx.fillStyle = showPlaceholder ? '#9e9e9e' : '#263238'
    ctx.textAlign = 'left'
    ctx.fillText(textToShow, textX, item.y + item.h / 2 + 1)

    // Draw Blinking Cursor if focused
    if (isFocused) {
      const showCursor = Math.floor(Date.now() / 500) % 2 === 0
      if (showCursor) {
        const cursorX = textX + (displayText ? ctx.measureText(displayText).width : 0) + 1
        const cursorH = fontSize * 1.1
        const cursorY = item.y + (item.h - cursorH) / 2
        ctx.beginPath()
        ctx.moveTo(cursorX, cursorY)
        ctx.lineTo(cursorX, cursorY + cursorH)
        ctx.strokeStyle = '#2196f3'
        ctx.lineWidth = 2
        ctx.stroke()
      }
    }

    ctx.restore()
    ctx.restore()
  }

  drawPanel(item) {
    const { ctx } = this
    ctx.save()
    this.roundedRectPath(ctx, item.x, item.y, item.w, item.h, 14)
    ctx.fillStyle = item.tintColor || '#ffffff'
    ctx.globalAlpha = item.tintColor ? 0.3 : 0.78
    ctx.fill()
    ctx.globalAlpha = 1
    ctx.strokeStyle = item.tintColor || 'rgba(69, 90, 100, 0.45)'
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.fillStyle = '#455a64'
    ctx.font = 'bold 16px "Microsoft JhengHei", sans-serif'
    ctx.textAlign = 'left'
    ctx.textBaseline = 'top'
    ctx.fillText(item.label, item.x + 14, item.y + 12, item.w - 28)
    ctx.restore()
  }

  drawUiImage(item) {
    const { ctx } = this
    ctx.save()
    if (item.image) {
      const scale = Math.min(item.w / item.image.width, item.h / item.image.height)
      const width = item.image.width * scale
      const height = item.image.height * scale
      ctx.drawImage(item.image, item.x + (item.w - width) / 2, item.y + (item.h - height) / 2, width, height)
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.7)'
      ctx.fillRect(item.x, item.y, item.w, item.h)
      ctx.strokeStyle = '#90a4ae'
      ctx.strokeRect(item.x, item.y, item.w, item.h)
      ctx.fillStyle = '#607d8b'
      ctx.font = '14px "Microsoft JhengHei", sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(`🖼️ ${item.label}`, item.x + item.w / 2, item.y + item.h / 2, item.w - 12)
    }
    ctx.restore()
  }

  drawCheckbox(item) {
    const { ctx } = this
    const box = Math.min(26, item.h - 10)
    ctx.save()
    ctx.fillStyle = '#fff'
    const accent = item.tintColor || '#43a047'
    ctx.strokeStyle = item.tintColor || (item.checked ? accent : '#78909c')
    ctx.lineWidth = 2
    ctx.fillRect(item.x + 5, item.y + (item.h - box) / 2, box, box)
    ctx.strokeRect(item.x + 5, item.y + (item.h - box) / 2, box, box)
    if (item.checked) {
      ctx.strokeStyle = accent
      ctx.lineWidth = 4
      ctx.beginPath()
      ctx.moveTo(item.x + 10, item.y + item.h / 2)
      ctx.lineTo(item.x + 16, item.y + item.h / 2 + 6)
      ctx.lineTo(item.x + 27, item.y + item.h / 2 - 7)
      ctx.stroke()
    }
    this.drawUiLabel(item, item.x + box + 14, item.y + item.h / 2, 'left')
    ctx.restore()
  }

  drawSlider(item) {
    const { ctx } = this
    const left = item.x + 12
    const right = item.x + item.w - 12
    const lineY = item.y + item.h * 0.68
    ctx.save()
    ctx.fillStyle = '#455a64'
    ctx.font = '14px "Microsoft JhengHei", sans-serif'
    ctx.textAlign = 'left'
    ctx.fillText(`${item.label} ${Math.round(item.value)}`, item.x + 6, item.y + 16)
    ctx.strokeStyle = '#cfd8dc'
    ctx.lineWidth = 8
    ctx.lineCap = 'round'
    ctx.beginPath(); ctx.moveTo(left, lineY); ctx.lineTo(right, lineY); ctx.stroke()
    const knobX = left + (right - left) * item.value / 100
    const accent = item.tintColor || '#42a5f5'
    ctx.strokeStyle = accent
    ctx.beginPath(); ctx.moveTo(left, lineY); ctx.lineTo(knobX, lineY); ctx.stroke()
    ctx.fillStyle = '#fff'; ctx.strokeStyle = accent; ctx.lineWidth = 3
    ctx.beginPath(); ctx.arc(knobX, lineY, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
    ctx.restore()
  }

  drawProgress(item) {
    const { ctx } = this
    ctx.save()
    this.roundedRectPath(ctx, item.x, item.y, item.w, item.h, item.h / 2)
    ctx.fillStyle = '#eceff1'; ctx.fill()
    ctx.save(); ctx.clip()
    ctx.fillStyle = item.tintColor || (item.value > 30 ? '#4caf50' : '#ef5350')
    ctx.fillRect(item.x, item.y, item.w * item.value / 100, item.h)
    ctx.restore()
    ctx.strokeStyle = '#78909c'; ctx.lineWidth = 2; ctx.stroke()
    ctx.fillStyle = '#263238'; ctx.font = 'bold 14px "Microsoft JhengHei", sans-serif'
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.fillText(`${item.label} ${Math.round(item.value)}%`, item.x + item.w / 2, item.y + item.h / 2)
    ctx.restore()
  }

  drawDialog(item) {
    const { ctx } = this
    ctx.save()
    this.roundedRectPath(ctx, item.x, item.y, item.w, item.h - 12, 12)
    ctx.fillStyle = item.tintColor || '#ffffff'; ctx.globalAlpha = item.tintColor ? 0.22 : 0.94; ctx.fill()
    ctx.globalAlpha = 1; ctx.strokeStyle = item.tintColor || '#546e7a'; ctx.lineWidth = 2; ctx.stroke()
    ctx.beginPath(); ctx.moveTo(item.x + 28, item.y + item.h - 13); ctx.lineTo(item.x + 42, item.y + item.h); ctx.lineTo(item.x + 54, item.y + item.h - 13)
    ctx.fillStyle = item.tintColor || '#ffffff'; ctx.globalAlpha = item.tintColor ? 0.22 : 0.94; ctx.fill()
    ctx.globalAlpha = 1; ctx.stroke()
    ctx.fillStyle = '#37474f'; ctx.font = '16px "Microsoft JhengHei", sans-serif'
    ctx.textAlign = 'left'; ctx.textBaseline = 'top'
    ctx.fillText(item.label, item.x + 16, item.y + 16, item.w - 32)
    ctx.restore()
  }

  drawOptions(item) {
    const { ctx } = this
    const options = item.options.length ? item.options : [item.label]
    const width = item.w / options.length
    ctx.save()
    options.forEach((option, index) => {
      ctx.fillStyle = index === item.selectedIndex ? (item.tintColor || '#e8f5e9') : 'rgba(255,255,255,0.92)'
      ctx.globalAlpha = index === item.selectedIndex && item.tintColor ? 0.24 : 1
      ctx.fillRect(item.x + width * index, item.y, width, item.h)
      ctx.globalAlpha = 1
      ctx.strokeStyle = index === item.selectedIndex ? (item.tintColor || '#43a047') : '#b0bec5'
      ctx.lineWidth = 2; ctx.strokeRect(item.x + width * index, item.y, width, item.h)
      ctx.fillStyle = '#37474f'; ctx.font = '14px "Microsoft JhengHei", sans-serif'
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      ctx.fillText(`${index === item.selectedIndex ? '●' : '○'} ${option}`, item.x + width * (index + 0.5), item.y + item.h / 2, width - 8)
    })
    ctx.restore()
  }

  drawList(item) {
    const selected = item.options[item.selectedIndex] || item.label
    this.drawSimpleInput({ ...item, label: selected })
    const { ctx } = this
    ctx.save(); ctx.fillStyle = '#455a64'; ctx.font = '18px sans-serif'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle'
    ctx.fillText('⌄', item.x + item.w - 10, item.y + item.h / 2); ctx.restore()
  }

  drawToast(item) {
    const { ctx } = this
    ctx.save()
    this.roundedRectPath(ctx, item.x, item.y, item.w, item.h, 12)
    const color = item.tintColor || '#263238'
    ctx.fillStyle = color; ctx.globalAlpha = item.tintColor ? 0.92 : 0.9; ctx.fill(); ctx.globalAlpha = 1
    ctx.fillStyle = contrastColor(color); ctx.font = 'bold 16px "Microsoft JhengHei", sans-serif'
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
    ctx.fillText(`✨ ${item.label}`, item.x + item.w / 2, item.y + item.h / 2, item.w - 20)
    ctx.restore()
  }

  drawUiLabel(item, x, y, align = 'center') {
    const { ctx } = this
    ctx.fillStyle = '#37474f'
    ctx.font = '15px "Microsoft JhengHei", sans-serif'
    ctx.textAlign = align
    ctx.textBaseline = 'middle'
    ctx.fillText(item.label, x, y, Math.max(1, item.w - (x - item.x) - 8))
  }

  spriteImage(sprite) {
    if (!sprite.tintColor) return sprite.image
    const width = Math.max(1, Math.round(sprite.w))
    const height = Math.max(1, Math.round(sprite.h))
    const cache = sprite.tintCache
    if (cache && cache.image === sprite.image && cache.color === sprite.tintColor &&
        cache.width === width && cache.height === height) return cache.canvas

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(sprite.image, 0, 0, width, height)
    ctx.globalCompositeOperation = 'source-atop'
    ctx.globalAlpha = 0.58
    ctx.fillStyle = sprite.tintColor
    ctx.fillRect(0, 0, width, height)
    sprite.tintCache = { image: sprite.image, color: sprite.tintColor, width, height, canvas }
    return canvas
  }

  // Scene 編輯模式的選取框。遊戲執行時不呼叫，因此不會混進 Game 畫面。
  textBounds(text) {
    const ctx = this.ctx
    ctx.save()
    ctx.font = `${text.size || 24}px "Microsoft JhengHei", sans-serif`
    const metrics = ctx.measureText(text.text)
    ctx.restore()
    const width = Math.max(12, metrics.width)
    const height = text.size || 24
    return { x: text.x - width / 2, y: text.y - height, w: width, h: height }
  }

  renderSelection(item) {
    if (!item || !item.visible) return
    const isSprite = this.sprites.has(item)
    const isText = this.texts.includes(item)
    const isUi = this.uiElements.includes(item)
    if (!isSprite && !isText && !isUi) return
    const bounds = isText ? this.textBounds(item) : item
    const { ctx } = this
    ctx.save()
    ctx.strokeStyle = '#2e7d32'
    ctx.lineWidth = 2
    ctx.setLineDash([6, 4])
    ctx.strokeRect(bounds.x - 3, bounds.y - 3, bounds.w + 6, bounds.h + 6)
    ctx.setLineDash([])
    const handleSize = 12
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(bounds.x + bounds.w - handleSize / 2, bounds.y + bounds.h - handleSize / 2, handleSize, handleSize)
    ctx.strokeStyle = '#2e7d32'
    ctx.strokeRect(bounds.x + bounds.w - handleSize / 2, bounds.y + bounds.h - handleSize / 2, handleSize, handleSize)
    ctx.restore()
  }
}
