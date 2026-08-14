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
