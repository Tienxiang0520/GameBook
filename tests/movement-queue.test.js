import test from 'node:test'
import assert from 'node:assert/strict'

import { GameWorld } from '../src/game.js'

function createWorld(width = 640, height = 480) {
  return new GameWorld({ width, height, getContext: () => ({}) })
}

test('different sprites share one movement order', () => {
  const world = createWorld()
  const cat = world.addSprite('貓', null, 0, 0, 32)
  const dog = world.addSprite('狗', null, 0, 40, 32)

  cat.往右(100, 100)
  dog.往右(100, 100)

  world.updateMovementQueue(0.1)
  assert.equal(cat.x, 10)
  assert.equal(dog.x, 0)

  for (let index = 0; index < 9; index++) world.updateMovementQueue(0.1)
  assert.equal(cat.x, 100)
  assert.equal(dog.x, 0)

  world.updateMovementQueue(0.1)
  assert.equal(dog.x, 10)
})

test('keyboard control pauses while the sprite has queued movement', () => {
  const world = createWorld()
  const cat = world.addSprite('貓', null, 0, 0, 32)
  const dog = world.addSprite('狗', null, 0, 40, 32)
  dog.使用方向鍵(100)
  cat.往右(100, 100)
  dog.往右(100, 100)

  world.updatePlayerControls(new Set(['ArrowRight']), 0.1)
  assert.equal(dog.x, 0)
  assert.equal(dog.controlVelocityX, 0)

  world.clearMovementQueue()
  world.updatePlayerControls(new Set(['ArrowRight']), 0.1)
  assert.equal(dog.x, 10)
})

test('autonomous movement pauses while the sprite has queued movement', () => {
  const world = createWorld()
  const cat = world.addSprite('貓', null, 0, 0, 32)
  cat.持續往右(50)
  cat.往下(100, 100)

  world.updateAutonomousMovement(0.1)
  assert.equal(cat.x, 0)

  world.clearMovementQueue()
  world.updateAutonomousMovement(0.1)
  assert.equal(cat.x, 5)
})

test('stay-on-screen clamps a one-shot movement target before playback', () => {
  const world = createWorld()
  const cat = world.addSprite('貓', null, 600, 20, 32)
  cat.留在畫面內()
  cat.往右(100, 100)

  world.updateMovementQueue(0.1)

  assert.equal(cat.x, 608)
  assert.equal(world.hasPendingMovement(), false)
})

test('wait holds the global queue between two movements', () => {
  const world = createWorld()
  const cat = world.addSprite('貓', null, 0, 0, 32)
  cat.往右(10, 100)
  world.queueWait(0.2)
  cat.往下(10, 100)

  world.updateMovementQueue(0.1)
  assert.equal(cat.x, 10)
  assert.equal(cat.y, 0)

  world.updateMovementQueue(0.1)
  assert.equal(world.movementState().active, 'wait')
  assert.equal(cat.y, 0)

  world.updateMovementQueue(0.1)
  assert.equal(world.movementState().active, null)
  assert.equal(cat.y, 0)

  world.updateMovementQueue(0.1)
  assert.equal(cat.y, 10)
  assert.equal(world.hasPendingMovement(), false)
})

test('global wait freezes controls and autonomous movement', () => {
  const world = createWorld()
  const cat = world.addSprite('貓', null, 0, 0, 32)
  cat.使用方向鍵(100)
  cat.持續往下(50)
  world.queueWait(1)
  world.updateMovementQueue(0.1)

  world.updatePlayerControls(new Set(['ArrowRight']), 0.1)
  world.updateAutonomousMovement(0.1)
  assert.equal(cat.x, 0)
  assert.equal(cat.y, 0)
})

test('zero wait is skipped and invalid waits are rejected', () => {
  const world = createWorld()

  world.queueWait(0)
  assert.equal(world.hasPendingMovement(), false)
  assert.throws(() => world.queueWait(-1), /等待\(\) 的秒數必須是 0 或正數/)
  assert.throws(() => world.queueWait('不是數字'), /等待\(\) 的秒數必須是 0 或正數/)
})

test('clearing the queue cancels an active wait', () => {
  const world = createWorld()
  world.queueWait(1)
  world.updateMovementQueue(0.1)
  assert.equal(world.movementState().active, 'wait')

  world.clearMovementQueue()
  assert.equal(world.hasPendingMovement(), false)
  assert.equal(world.movementState().waitRemaining, 0)
})
