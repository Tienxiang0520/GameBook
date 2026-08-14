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
  const intervals = new Map()
  const countdowns = new Map()
  let pausedAt = null

  function now() {
    return performance.now()
  }

  return {
    reset_runtime() {
      intervals.clear()
      countdowns.clear()
      pausedAt = null
    },

    pause_runtime() {
      if (pausedAt == null) pausedAt = now()
    },

    resume_runtime() {
      if (pausedAt == null) return
      const pausedFor = now() - pausedAt
      for (const timer of intervals.values()) timer.next += pausedFor
      for (const timer of countdowns.values()) timer.deadline += pausedFor
      pausedAt = null
    },

    every(seconds, key) {
      const duration = Math.max(0.01, Number(seconds) || 0) * 1000
      const timerKey = String(key)
      const current = now()
      let timer = intervals.get(timerKey)
      if (!timer || timer.duration !== duration) {
        timer = { duration, next: current + duration }
        intervals.set(timerKey, timer)
        return false
      }
      if (current < timer.next) return false
      do timer.next += timer.duration
      while (timer.next <= current)
      return true
    },

    start_countdown(name, seconds) {
      const duration = Math.max(0, Number(seconds) || 0) * 1000
      countdowns.set(String(name), { deadline: now() + duration, fired: false })
    },

    countdown_done(name) {
      const timer = countdowns.get(String(name))
      if (!timer || timer.fired || now() < timer.deadline) return false
      timer.fired = true
      return true
    },

    countdown_remaining(name) {
      const timer = countdowns.get(String(name))
      if (!timer) return 0
      return Math.max(0, Math.ceil((timer.deadline - now()) / 1000))
    },

    wait(seconds) {
      world.queueWait(seconds)
    },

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

    add_sprite(name, x, y, size) {
      const sx = x == null ? 200 : x
      const sy = y == null ? 200 : y
      const spriteSize = size == null ? 32 : Math.max(16, Math.min(256, Number(size)))
      const sprite = world.addSprite(String(name), null, sx, sy, spriteSize)
      // 素材庫有同名圖片就換上（非同步載入，載好前先顯示色塊）
      const asset = findAsset(String(name), 'image')
      if (asset) {
        loadAssetImage(asset)
          .then((img) => { sprite.image = img; world.render() })
          .catch(() => {})
      }
      return sprite
    },

    add_text(text, x, y, size, color) {
      return world.addText(String(text), x, y, size, color)
    },

    add_ui(type, label, x, y, width, height) {
      const uiType = String(type)
      const uiLabel = String(label ?? '')
      const item = world.addUiElement(uiType, uiLabel, x, y, width, height)
      if (uiType === 'image') {
        const asset = findAsset(uiLabel, 'image')
        if (asset) {
          loadAssetImage(asset)
            .then((image) => { item.image = image; world.render() })
            .catch(() => {})
        }
      }
      return item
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

    set_score(value) { world.setScore(value) },
    add_score(points) { world.addScore(points) },
    get_score() { return world.getScore() },
    set_lives(count) { world.setLives(count) },
    lose_life(count) { world.loseLife(count) },
    get_lives() { return world.getLives() },
    start_timer(seconds) { world.startTimer(seconds) },
    game_over(message, success) { world.setGameOver(message, success) },
    on_key_press(key, callback) { world.onKeyPress(key, callback) },
    on_timer_end(callback) { world.onTimerEnd(callback) },
    on_zero_lives(callback) { world.onZeroLives(callback) },
  }
}

// 每次執行前注入 Python 全域的中文指令與迴圈安全守護
export const PYTHON_BOOTSTRAP = `
import ast as _gb_ast
import inspect as _gb_inspect
import math as _gb_math
import random as _gb_random

_GB_MAX_LOOP_ITERATIONS = 100000
_gb_loop_counter = 0

def _gb_reset_loop_counter():
    global _gb_loop_counter
    _gb_loop_counter = 0

def _gb_loop_guard():
    global _gb_loop_counter
    _gb_loop_counter += 1
    if _gb_loop_counter > _GB_MAX_LOOP_ITERATIONS:
        raise RuntimeError("⚠️ 迴圈執行次數過多（超過 100,000 次），可能陷入無窮迴圈了！請檢查 while 或 for 條件。")

class _GbLoopTransformer(_gb_ast.NodeTransformer):
    def visit_While(self, node):
        self.generic_visit(node)
        guard_call = _gb_ast.Expr(
            value=_gb_ast.Call(
                func=_gb_ast.Name(id='_gb_loop_guard', ctx=_gb_ast.Load()),
                args=[],
                keywords=[]
            )
        )
        _gb_ast.copy_location(guard_call, node)
        node.body.insert(0, guard_call)
        return node

    def visit_For(self, node):
        self.generic_visit(node)
        guard_call = _gb_ast.Expr(
            value=_gb_ast.Call(
                func=_gb_ast.Name(id='_gb_loop_guard', ctx=_gb_ast.Load()),
                args=[],
                keywords=[]
            )
        )
        _gb_ast.copy_location(guard_call, node)
        node.body.insert(0, guard_call)
        return node

def _gb_run_code(source_code):
    _gb_reset_loop_counter()
    _gb_clear_callbacks()
    try:
        tree = _gb_ast.parse(source_code)
        transformer = _GbLoopTransformer()
        transformed = transformer.visit(tree)
        _gb_ast.fix_missing_locations(transformed)
        code_obj = compile(transformed, filename="<gamebook>", mode="exec")
        exec(code_obj, globals())
    except SyntaxError:
        exec(source_code, globals())

_gb_callbacks = {}
_gb_cb_counter = 0

def _gb_register_cb(fn):
    global _gb_cb_counter
    if fn is None:
        return None
    _gb_cb_counter += 1
    cb_id = _gb_cb_counter
    _gb_callbacks[cb_id] = fn
    return cb_id

def _gb_trigger_cb(cb_id, *args):
    cb = _gb_callbacks.get(cb_id)
    if cb:
        wrapped_args = [
            _GbSpriteWrapper(a) if hasattr(a, 'x') and hasattr(a, 'y') and not isinstance(a, _GbSpriteWrapper) else a
            for a in args
        ]
        try:
            import inspect
            sig = inspect.signature(cb)
            param_count = len(sig.parameters)
            if param_count == 0:
                cb()
            else:
                cb(*wrapped_args[:param_count])
        except Exception as e:
            try:
                cb(*wrapped_args)
            except TypeError:
                cb()
            except Exception as e2:
                import traceback
                print("CALLBACK ERROR:", traceback.format_exc())
                raise e2

def _gb_call_lifecycle_update(dt):
    update_fn = globals().get('更新') or globals().get('update')
    if update_fn:
        try:
            import inspect
            sig = inspect.signature(update_fn)
            if len(sig.parameters) == 0:
                update_fn()
            else:
                update_fn(dt)
        except Exception as e:
            try:
                update_fn(dt)
            except TypeError:
                update_fn()
            except Exception as e2:
                raise e2

def _gb_clear_callbacks():
    global _gb_callbacks, _gb_cb_counter
    _gb_callbacks.clear()
    _gb_cb_counter = 0

class _GbSpriteWrapper:
    def __init__(self, raw):
        self._raw = raw
    def __getattr__(self, name):
        return getattr(self._raw, name)
    def __setattr__(self, name, value):
        if name == '_raw':
            super().__setattr__(name, value)
        else:
            setattr(self._raw, name, value)
    def __eq__(self, other):
        return self._raw == getattr(other, '_raw', other)
    def __hash__(self):
        return hash(self._raw)
    def 碰到(self, other):
        _target_raw = getattr(other, '_raw', other)
        return bool(self._raw.碰到(_target_raw))
    def collides(self, other):
        return self.碰到(other)
    def 碰到哪一個(self, name):
        res = self._raw.碰到哪一個(name)
        return _GbSpriteWrapper(res) if res is not None else None
    def collided_with(self, name):
        return self.碰到哪一個(name)
    def 碰到就刪除(self, other):
        _target_raw = getattr(other, '_raw', other)
        self._raw.碰到就刪除(_target_raw)
    def delete_on_collision(self, other):
        self.碰到就刪除(other)
    def 碰到時(self, target, callback):
        _target_raw = getattr(target, '_raw', target)
        _cb_id = _gb_register_cb(callback)
        self._raw.碰到時(_target_raw, _cb_id)
    def on_collision(self, target, callback):
        self.碰到時(target, callback)
    def 點擊時(self, callback):
        _cb_id = _gb_register_cb(callback)
        self._raw.點擊時(_cb_id)
    def on_click(self, callback):
        self.點擊時(callback)

class _GbUiWrapper:
    def __init__(self, raw):
        self._raw = raw
    def __getattr__(self, name):
        return getattr(self._raw, name)
    def __setattr__(self, name, value):
        if name == '_raw':
            super().__setattr__(name, value)
        else:
            setattr(self._raw, name, value)
    def __eq__(self, other):
        return self._raw == getattr(other, '_raw', other)
    def __hash__(self):
        return hash(self._raw)
    def 點擊時(self, callback):
        _cb_id = _gb_register_cb(callback)
        self._raw.點擊時(_cb_id)
    def on_click(self, callback):
        self.點擊時(callback)

def 隨機數(最小值, 最大值):
    try:
        _min = float(最小值)
        _max = float(最大值)
    except (TypeError, ValueError):
        raise ValueError("隨機數() 的範圍必須是數字，例如：隨機數(1, 10)")
    if not _gb_math.isfinite(_min) or not _gb_math.isfinite(_max):
        raise ValueError("隨機數() 的範圍必須是有效數字，例如：隨機數(1, 10)")
    if _min > _max:
        _min, _max = _max, _min
    return _gb_random.randint(int(_min), int(_max))

def 背景(名字):
    __gb.set_background(名字)

def 角色(名字, x=None, y=None, 大小=None):
    return _GbSpriteWrapper(__gb.add_sprite(名字, x, y, 大小))

def 文字(內容, x=None, y=None, 大小=None, 顏色=None):
    return _GbUiWrapper(__gb.add_text(內容, x, y, 大小, 顏色))

def 輸入框(提示="請輸入文字", x=None, y=None, 寬度=None, 高度=None):
    return _GbUiWrapper(__gb.add_ui("input", 提示, x, y, 寬度, 高度))

def 按鈕(內容="按鈕", x=None, y=None, 寬度=None, 高度=None):
    return _GbUiWrapper(__gb.add_ui("button", 內容, x, y, 寬度, 高度))

def 圖片(素材="貓", x=None, y=None, 寬度=None, 高度=None):
    return _GbUiWrapper(__gb.add_ui("image", 素材, x, y, 寬度, 高度))

def 面板(標題="選單", x=None, y=None, 寬度=None, 高度=None):
    return _GbUiWrapper(__gb.add_ui("panel", 標題, x, y, 寬度, 高度))

def 勾選框(內容="開啟音效", x=None, y=None, 寬度=None, 高度=None):
    return _GbUiWrapper(__gb.add_ui("checkbox", 內容, x, y, 寬度, 高度))

def 滑桿(內容="音量", x=None, y=None, 寬度=None, 高度=None):
    return _GbUiWrapper(__gb.add_ui("slider", 內容, x, y, 寬度, 高度))

def 進度條(內容="血量", x=None, y=None, 寬度=None, 高度=None):
    return _GbUiWrapper(__gb.add_ui("progress", 內容, x, y, 寬度, 高度))

def 對話框(內容="你好！", x=None, y=None, 寬度=None, 高度=None):
    return _GbUiWrapper(__gb.add_ui("dialog", 內容, x, y, 寬度, 高度))

def 選項按鈕(選項="簡單 / 普通 / 困難", x=None, y=None, 寬度=None, 高度=None):
    return _GbUiWrapper(__gb.add_ui("options", 選項, x, y, 寬度, 高度))

def 清單(選項="貓 / 狗 / 兔子", x=None, y=None, 寬度=None, 高度=None):
    return __gb.add_ui("list", 選項, x, y, 寬度, 高度)

def 提示框(內容="過關！", x=None, y=None, 寬度=None, 高度=None):
    return __gb.add_ui("toast", 內容, x, y, 寬度, 高度)

def 按著(鍵):
    return __gb.is_key_down(鍵)

def 音效(名字):
    __gb.play_sound(名字)

def 音樂(名字):
    __gb.play_music(名字)

def 停音樂():
    __gb.stop_music()

def 每隔(秒數, 名字=None):
    if 名字 is None:
        _frame = _gb_inspect.currentframe().f_back
        名字 = f"{_frame.f_code.co_name}:{_frame.f_lineno}"
    return __gb.every(秒數, 名字)

def 倒數(名字, 秒數):
    __gb.start_countdown(名字, 秒數)

def 時間到(名字):
    return __gb.countdown_done(名字)

def 剩餘時間(名字):
    return __gb.countdown_remaining(名字)

def 等待(秒數):
    try:
        _秒數 = float(秒數)
    except (TypeError, ValueError):
        raise ValueError("等待() 的秒數必須是 0 或正數，例如：等待(0.5)")
    if not _gb_math.isfinite(_秒數) or _秒數 < 0:
        raise ValueError("等待() 的秒數必須是 0 或正數，例如：等待(0.5)")
    __gb.wait(_秒數)

# English creation functions use English keyword parameter names.
background = 背景

def sprite(name, x=None, y=None, size=None):
    return _GbSpriteWrapper(__gb.add_sprite(name, x, y, size))

def text(content, x=None, y=None, size=None, color=None):
    return _GbUiWrapper(__gb.add_text(content, x, y, size, color))

def input_box(placeholder="Enter text", x=None, y=None, width=None, height=None):
    return _GbUiWrapper(__gb.add_ui("input", placeholder, x, y, width, height))

def button(text="Button", x=None, y=None, width=None, height=None):
    return _GbUiWrapper(__gb.add_ui("button", text, x, y, width, height))

def image(asset="貓", x=None, y=None, width=None, height=None):
    return _GbUiWrapper(__gb.add_ui("image", asset, x, y, width, height))

def panel(title="Menu", x=None, y=None, width=None, height=None):
    return _GbUiWrapper(__gb.add_ui("panel", title, x, y, width, height))

def checkbox(text="Sound", x=None, y=None, width=None, height=None):
    return _GbUiWrapper(__gb.add_ui("checkbox", text, x, y, width, height))

def slider(text="Volume", x=None, y=None, width=None, height=None):
    return _GbUiWrapper(__gb.add_ui("slider", text, x, y, width, height))

def progress_bar(text="Health", x=None, y=None, width=None, height=None):
    return _GbUiWrapper(__gb.add_ui("progress", text, x, y, width, height))

def dialog(text="Hello!", x=None, y=None, width=None, height=None):
    return _GbUiWrapper(__gb.add_ui("dialog", text, x, y, width, height))

def option_buttons(options="Easy / Normal / Hard", x=None, y=None, width=None, height=None):
    return _GbUiWrapper(__gb.add_ui("options", options, x, y, width, height))

def list_box(options="Cat / Dog / Rabbit", x=None, y=None, width=None, height=None):
    return _GbUiWrapper(__gb.add_ui("list", options, x, y, width, height))

def toast(text="You win!", x=None, y=None, width=None, height=None):
    return _GbUiWrapper(__gb.add_ui("toast", text, x, y, width, height))

def random_number(minimum, maximum):
    try:
        _min = float(minimum)
        _max = float(maximum)
    except (TypeError, ValueError):
        raise ValueError("random_number() ranges must be numbers, e.g. random_number(1, 10)")
    if not _gb_math.isfinite(_min) or not _gb_math.isfinite(_max):
        raise ValueError("random_number() ranges must be valid numbers, e.g. random_number(1, 10)")
    if _min > _max:
        _min, _max = _max, _min
    return _gb_random.randint(int(_min), int(_max))

key_down = 按著
sound = 音效
music = 音樂
stop_music = 停音樂
every = 每隔
countdown = 倒數
time_up = 時間到
time_left = 剩餘時間
wait = 等待

def 設定分數(數值):
    __gb.set_score(數值)

def 加分(點數=1):
    __gb.add_score(點數)

def 目前分數():
    return __gb.get_score()

def 設定生命(數量):
    __gb.set_lives(數量)

def 扣生命(數量=1):
    __gb.lose_life(數量)

def 目前生命():
    return __gb.get_lives()

def 開始倒數(秒數):
    __gb.start_timer(秒數)

def 遊戲結束(訊息="遊戲結束！", 成功=True):
    __gb.game_over(訊息, 成功)

def 按鍵按下時(按鍵, 函式):
    _cb_id = _gb_register_cb(函式)
    __gb.on_key_press(按鍵, _cb_id)

def 倒數結束時(函式):
    _cb_id = _gb_register_cb(函式)
    __gb.on_timer_end(_cb_id)

def 生命歸零時(函式):
    _cb_id = _gb_register_cb(函式)
    __gb.on_zero_lives(_cb_id)

set_score = 設定分數
add_score = 加分
get_score = 目前分數
set_lives = 設定生命
lose_life = 扣生命
get_lives = 目前生命
start_timer = 開始倒數
game_over = 遊戲結束
on_key_press = 按鍵按下時
on_timer_end = 倒數結束時
on_zero_lives = 生命歸零時
`
