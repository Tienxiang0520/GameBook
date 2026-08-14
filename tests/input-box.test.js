import test from 'node:test'
import assert from 'node:assert/strict'

import { GameWorld } from '../src/game.js'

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

test('input box creation, placeholder, set_text and get_text', () => {
  const world = createWorld()
  const box = world.addUiElement('input', '請輸入名字', 100, 100, 200, 50)
  assert.equal(box.placeholder, '請輸入名字')
  assert.equal(box.取得內容(), '')
  assert.equal(box.get_text(), '')

  box.設定內容('小明')
  assert.equal(box.取得內容(), '小明')
  assert.equal(box.get_text(), '小明')

  box.set_text('Alice')
  assert.equal(box.取得內容(), 'Alice')
  assert.equal(box.get_text(), 'Alice')
})

test('input box focus and blur behavior', () => {
  const world = createWorld()
  const box = world.addUiElement('input', '姓名', 100, 100, 200, 50)

  let focusedItem = null
  let blurredItem = null
  world.onInputFocus = (item) => { focusedItem = item }
  world.onInputBlur = (item) => { blurredItem = item }

  box.取得焦點()
  assert.equal(world.focusedInput, box)
  assert.equal(focusedItem, box)

  world.blurInput()
  assert.equal(world.focusedInput, null)
  assert.equal(blurredItem, box)

  box.focus()
  assert.equal(world.focusedInput, box)
})

test('clickAt handles focus and blur on input boxes', () => {
  const world = createWorld()
  const box = world.addUiElement('input', '姓名', 100, 100, 200, 50)
  assert.equal(world.focusedInput, null)

  // Click inside box -> focuses
  world.clickAt(150, 125)
  assert.equal(world.focusedInput, box)

  // Click outside box -> blurs
  world.clickAt(400, 400)
  assert.equal(world.focusedInput, null)
})

test('player controls are frozen when input box is focused', () => {
  const world = createWorld()
  const cat = world.addSprite('貓', null, 100, 100, 32)
  cat.arrowControlSpeed = 180

  const pressed = new Set(['ArrowRight'])
  world.updatePlayerControls(pressed, 0.1)
  assert.ok(cat.x > 100, 'cat should move when not focused')

  const initialX = cat.x
  const box = world.addUiElement('input', '輸入', 100, 100, 200, 50)
  box.取得焦點()

  world.updatePlayerControls(pressed, 0.1)
  assert.equal(cat.x, initialX, 'cat should not move while input box is focused')
})

test('deleting a focused input box automatically blurs it', () => {
  const world = createWorld()
  const box = world.addUiElement('input', '輸入', 100, 100, 200, 50)
  box.取得焦點()
  assert.equal(world.focusedInput, box)

  box.刪除()
  assert.equal(world.focusedInput, null)
})
