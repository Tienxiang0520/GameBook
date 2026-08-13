// src/api.js — Python 指令的 JS 橋接層（第 7 步）
// Python 端的 背景()/角色()/文字()/音效() 定義在 PYTHON_BOOTSTRAP，
// 實際動作都呼叫這裡的 gameApi（操作 GameWorld）。

import { findAsset, loadAssetImage } from './assets.js'
import { getSettings } from './settings.js'

// 背景音樂播放器（全遊戲只有一個，換歌時停掉舊的）
let musicAudio = null

// 素材系統接上前的內建背景色（素材庫找不到名字時用）
const BUILTIN_BACKGROUNDS = {
  '草原': '#a5d6a7',
  '海洋': '#81d4fa',
  '夜晚': '#3949ab',
  '沙漠': '#ffe082',
  '天空': '#bbdefb',
}

// 按鍵名稱對照：中文/英文小寫 → 瀏覽器 key
const KEY_MAP = {
  '→': 'ArrowRight',
  '←': 'ArrowLeft',
  '↑': 'ArrowUp',
  '↓': 'ArrowDown',
  'right': 'ArrowRight',
  'left': 'ArrowLeft',
  'up': 'ArrowUp',
  'down': 'ArrowDown',
  '空白': ' ',
  '空白鍵': ' ',
  'space': ' ',
  'enter': 'Enter',
  '回車': 'Enter',
  '換行': 'Enter',
  'shift': 'Shift',
  'ctrl': 'Control',
  'control': 'Control',
  'alt': 'Alt',
  'esc': 'Escape',
  'escape': 'Escape',
}

export function createGameApi(world, pressedKeys) {
  return {
    set_background(name) {
      // 素材庫有同名圖片就用圖片，否則用內建色
      const asset = findAsset(name, 'image')
      if (asset) {
        loadAssetImage(asset)
          .then((img) => { world.setBackgroundImage(img); world.render() })
          .catch(() => world.setBackgroundColor(BUILTIN_BACKGROUNDS[name] || '#a5d6a7'))
        return
      }
      world.setBackgroundColor(BUILTIN_BACKGROUNDS[name] || '#a5d6a7')
    },

    add_sprite(name, x, y) {
      const sx = x == null ? 200 : x
      const sy = y == null ? 200 : y
      const sprite = world.addSprite(String(name), null, sx, sy)
      // 素材庫有同名圖片就換上（非同步載入，載好前先顯示色塊）
      const asset = findAsset(String(name), 'image')
      if (asset) {
        loadAssetImage(asset)
          .then((img) => { sprite.image = img; world.render() })
          .catch(() => {})
      }
      return sprite
    },

    add_text(text) {
      world.addText(String(text))
    },

    is_key_down(key) {
      if (!key) return false
      const strKey = String(key)
      const k = KEY_MAP[strKey] ?? KEY_MAP[strKey.toLowerCase()] ?? strKey
      if (pressedKeys.has(k)) return true
      if (k.length === 1) {
        return pressedKeys.has(k.toLowerCase()) || pressedKeys.has(k.toUpperCase())
      }
      return false
    },

    play_sound(name) {
      const asset = findAsset(name, 'audio')
      if (!asset) {
        console.log('[音效] 找不到：', name)
        return
      }
      try {
        const audio = new Audio(asset.url)
        audio.volume = getSettings().volume
        audio.play().catch((err) => console.log('[音效] 播放錯誤：', err))
      } catch {
        // 音效失敗不擋遊戲
      }
    },

    // 背景音樂：一直循環播放，換歌時停掉舊的
    play_music(name) {
      const asset = findAsset(name, 'audio')
      if (!asset) {
        console.log('[音樂] 找不到：', name)
        return
      }
      if (musicAudio) {
        musicAudio.pause()
        musicAudio = null
      }
      try {
        const audio = new Audio(asset.url)
        audio.loop = true
        audio.volume = getSettings().volume
        audio.play().catch(() => {})
        musicAudio = audio
      } catch {
        // 音樂失敗不擋遊戲
      }
    },

    stop_music() {
      if (musicAudio) {
        musicAudio.pause()
        musicAudio = null
      }
    },

    remove_sprite(target) {
      world.removeSprite(target)
    },
  }
}

// 每次執行前注入 Python 全域的中文指令
export const PYTHON_BOOTSTRAP = `
def 背景(名字):
    __gb.set_background(名字)

def 角色(名字, x=None, y=None):
    return __gb.add_sprite(名字, x, y)

def 文字(內容):
    __gb.add_text(內容)

def 按著(鍵):
    return __gb.is_key_down(鍵)

def 音效(名字):
    __gb.play_sound(名字)

def 音樂(名字):
    __gb.play_music(名字)

def 停音樂():
    __gb.stop_music()

def 刪除(目標):
    __gb.remove_sprite(目標)

def 移除(目標):
    __gb.remove_sprite(目標)

def 消滅(目標):
    __gb.remove_sprite(目標)

def 銷毀(目標):
    __gb.remove_sprite(目標)
`
