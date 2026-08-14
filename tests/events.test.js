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
