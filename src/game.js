// src/game.js — 遊戲世界（第 6 步：背景/角色/文字 + Canvas 渲染）
// 所有 Python 指令操作的「世界」都住在這裡。

const SPRITE_COLORS = ['#ef5350', '#42a5f5', '#ffca28', '#66bb6a', '#ab47bc', '#ff7043']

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
    }

    // ── 角色方法（第 8 步）────────────────────
    // 用 closure 綁定 sprite，Pyodide 的 JSProxy 呼叫時沒有 this 問題
    sprite.往右 = (步數 = 10) => { sprite.x += 步數 }
    sprite.往左 = (步數 = 10) => { sprite.x -= 步數 }
    sprite.往上 = (步數 = 10) => { sprite.y -= 步數 }
    sprite.往下 = (步數 = 10) => { sprite.y += 步數 }
    sprite.位置 = (x, y) => { sprite.x = x; sprite.y = y }
    sprite.隱藏 = () => { sprite.visible = false }
    sprite.出現 = () => { sprite.visible = true }
    const destroy = () => { world.removeSprite(sprite) }
    sprite.刪除 = destroy
    sprite.移除 = destroy
    sprite.消滅 = destroy
    sprite.銷毀 = destroy
    sprite.碰到 = (其他) => {
      // 雙方如果有任何一方被隱藏，就不算碰撞
      if (!sprite.visible) return false

      // 若其他是字串（例如 "金幣"），回傳第一個碰到的該類角色物件
      if (typeof 其他 === 'string') {
        for (const o of world.sprites) {
          if (o === sprite || o.name !== 其他 || !o.visible) continue
          if (sprite.x < o.x + o.w && sprite.x + sprite.w > o.x &&
              sprite.y < o.y + o.h && sprite.y + sprite.h > o.y) {
            return o // 回傳被碰到的物件，這樣 Python 端能直接拿到它
          }
        }
        return false
      } 
      // 若其他是物件（例如 金幣1），直接檢查該物件
      else if (其他 && typeof 其他 === 'object') {
        const o = 其他
        // 如果對方被隱藏，或者已經從世界上刪除，就不算碰撞
        if (!o.visible || !world.sprites.has(o)) return false

        if (sprite.x < o.x + o.w && sprite.x + sprite.w > o.x &&
            sprite.y < o.y + o.h && sprite.y + sprite.h > o.y) {
          return o // 回傳被碰到的自己，作為 True 使用
        }
        return false
      }
      return false
    }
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

    this.sprites.add(sprite)
    return sprite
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

  addText(text) {
    // 同一句話連續出現時原地更新，避免每幀疊加（例如碰到時的提示文字）
    const last = this.texts[this.texts.length - 1]
    if (last && last.text === text) {
      last.x = this.canvas.width / 2
      return
    }
    this.texts.push({ text, x: this.canvas.width / 2, y: 60 })
  }

  // AABB 碰撞（保留向下相容）
  hit(a, b) {
    const s1 = typeof a === 'string' ? this.getSprite(a) : a
    const s2 = typeof b === 'string' ? this.getSprite(b) : b
    if (!s1 || !s2) return false
    return s1.x < s2.x + s2.w && s1.x + s1.w > s2.x &&
           s1.y < s2.y + s2.h && s1.y + s1.h > s2.y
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
        ctx.drawImage(s.image, s.x, s.y, s.w, s.h)
      } else {
        ctx.fillStyle = s.color
        ctx.fillRect(s.x, s.y, s.w, s.h)
        ctx.strokeStyle = '#333'
        ctx.strokeRect(s.x, s.y, s.w, s.h)
        ctx.fillStyle = '#fff'
        ctx.font = '10px sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText(s.name, s.x + s.w / 2, s.y + s.h / 2 + 3)
      }
    }
    // 文字
    ctx.fillStyle = '#333'
    ctx.font = '24px "Microsoft JhengHei", sans-serif'
    ctx.textAlign = 'center'
    for (const t of this.texts) {
      ctx.fillText(t.text, t.x, t.y)
    }
  }
}
