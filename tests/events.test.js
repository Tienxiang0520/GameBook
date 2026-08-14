import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

import { GameWorld } from '../src/game.js'
import { PYTHON_BOOTSTRAP } from '../src/api.js'

function createWorld(width = 640, height = 480) {
  return new GameWorld({ width, height, getContext: () => ({
    save: () => {},
    restore: () => {},
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    textAlign: '',
    textBaseline: '',
    measureText: (text) => ({ width: text.length * 10 }),
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    closePath: () => {},
    rect: () => {},
    clip: () => {},
    fill: () => {},
    stroke: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    fillText: () => {},
    drawImage: () => {},
  }) })
}

test('sprite.碰到時 triggers once on contact and re-triggers only after separating', () => {
  const world = createWorld()
  const cat = world.addSprite('貓', null, 100, 100, 32)
  const coin = world.addSprite('金幣', null, 100, 100, 32)

  let hitCount = 0
  let hitTarget = null
  cat.碰到時(coin, (other) => {
    hitCount += 1
    hitTarget = other
  })

  // Frame 1: contact start -> trigger 1
  world.updateEventCollisions()
  assert.equal(hitCount, 1)
  assert.equal(hitTarget, coin)

  // Frame 2: still touching -> should not re-trigger
  world.updateEventCollisions()
  assert.equal(hitCount, 1)

  // Frame 3: separate
  coin.x = 300
  world.updateEventCollisions()
  assert.equal(hitCount, 1)

  // Frame 4: touch again -> trigger 2
  coin.x = 100
  world.updateEventCollisions()
  assert.equal(hitCount, 2)
})

test('sprite.點擊時 and ui.點擊時 trigger on clickAt', () => {
  const world = createWorld()
  const btn = world.addUiElement('button', '開始', 100, 100, 100, 50)
  const cat = world.addSprite('貓', null, 250, 250, 32)

  let btnClicked = 0
  let catClicked = 0

  btn.點擊時(() => { btnClicked += 1 })
  cat.點擊時(() => { catClicked += 1 })

  world.clickAt(150, 125)
  assert.equal(btnClicked, 1)
  assert.equal(catClicked, 0)

  world.clickAt(260, 260)
  assert.equal(btnClicked, 1)
  assert.equal(catClicked, 1)
})

test('onKeyPress edge-triggers on key down and resets on key up', () => {
  const world = createWorld()
  let spacePressed = 0

  world.onKeyPress(' ', () => {
    spacePressed += 1
  })

  const pressed = new Set([' '])
  world.updateEventKeys(pressed)
  assert.equal(spacePressed, 1)

  // Frame 2: held down -> no duplicate trigger
  world.updateEventKeys(pressed)
  assert.equal(spacePressed, 1)

  // Frame 3: release
  pressed.clear()
  world.updateEventKeys(pressed)
  assert.equal(spacePressed, 1)

  // Frame 4: press again -> trigger 2
  pressed.add(' ')
  world.updateEventKeys(pressed)
  assert.equal(spacePressed, 2)
})

test('onTimerEnd callback triggers when timer reaches zero', () => {
  const world = createWorld()
  let timerEnded = false

  world.onTimerEnd(() => {
    timerEnded = true
  })

  world.startTimer(5)
  world.updateHud(3)
  assert.equal(timerEnded, false)

  world.updateHud(2)
  assert.equal(timerEnded, true)
})

test('onZeroLives callback triggers when lives drop to zero', () => {
  const world = createWorld()
  let died = false

  world.onZeroLives(() => {
    died = true
  })

  world.setLives(2)
  world.loseLife(1)
  assert.equal(died, false)

  world.loseLife(1)
  assert.equal(died, true)
})

test('python callback registration and trigger for on_timer_end and click', () => {
  const runnerScript = `
class MockGB:
    def add_sprite(self, *args, **kwargs):
        class S:
            def 點擊時(self, cb_id): pass
            def 碰到時(self, target, cb_id): pass
        return S()
    def add_ui(self, *args, **kwargs):
        class UI:
            def 點擊時(self, cb_id): pass
        return UI()
    def on_key_press(self, *args): pass
    def on_timer_end(self, *args): pass
    def on_zero_lives(self, *args): pass

__gb = MockGB()

${PYTHON_BOOTSTRAP}

events_fired = []

def 打到地鼠(目標):
    events_fired.append("mole_hit")

def 按鈕加分():
    events_fired.append("btn_clicked")

def 結算分數():
    events_fired.append("timer_ended")

地鼠 = 角色("貓", x=320, y=220)
加分按鈕 = 按鈕("點我多拿 1 分", x=220, y=360)

地鼠.點擊時(打到地鼠)
加分按鈕.點擊時(按鈕加分)
倒數結束時(結算分數)

assert len(_gb_callbacks) == 3

# Simulate triggers
_gb_trigger_cb(1, 地鼠)
_gb_trigger_cb(2)
_gb_trigger_cb(3)

assert events_fired == ["mole_hit", "btn_clicked", "timer_ended"], f"fired: {events_fired}"
`
  const result = spawnSync('python', ['-c', runnerScript], {
    encoding: 'utf-8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    timeout: 3000,
  })
  assert.equal(result.status, 0, result.stderr)
})

test('python sprite wrapper unwrap and lifecycle update with dt parameter', () => {
  const runnerScript = `
class MockGB:
    def add_sprite(self, *args, **kwargs):
        class S:
            def __init__(self):
                self.x = 100
                self.y = 200
            def 碰到(self, target):
                # Verify raw unwrap: target should be S instance, not _GbSpriteWrapper
                return not hasattr(target, '_raw')
            def 碰到就刪除(self, target):
                assert not hasattr(target, '_raw')
            def 碰到哪一個(self, name):
                return S()
        return S()

__gb = MockGB()

${PYTHON_BOOTSTRAP}

貓 = 角色("貓", x=100, y=200)
金幣 = 角色("金幣", x=100, y=200)

assert 貓.碰到(金幣) == True
貓.碰到就刪除(金幣)
碰到物 = 貓.碰到哪一個("金幣")
assert isinstance(碰到物, _GbSpriteWrapper)

# Test lifecycle update with dt parameter
updates = []
def 更新(秒差):
    updates.append(秒差)

_gb_call_lifecycle_update(0.016)
assert len(updates) == 1
assert abs(updates[0] - 0.016) < 0.0001
`
  const result = spawnSync('python', ['-c', runnerScript], {
    encoding: 'utf-8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    timeout: 3000,
  })
  assert.equal(result.status, 0, result.stderr)
})


