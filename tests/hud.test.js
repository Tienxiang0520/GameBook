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
    fill: () => {},
    stroke: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    fillText: () => {},
    drawImage: () => {},
  }) })
}

test('score management: setScore, addScore, getScore', () => {
  const world = createWorld()
  assert.equal(world.getScore(), 0)
  assert.equal(world.hud.score, null)

  world.setScore(100)
  assert.equal(world.getScore(), 100)
  assert.equal(world.hud.score, 100)

  world.addScore(25)
  assert.equal(world.getScore(), 125)

  world.addScore(-50)
  assert.equal(world.getScore(), 75)
})

test('lives management: setLives, loseLife, zero lives triggers game over', () => {
  const world = createWorld()
  world.setLives(3)
  assert.equal(world.getLives(), 3)
  assert.equal(world.isGameOver(), false)

  world.loseLife(1)
  assert.equal(world.getLives(), 2)
  assert.equal(world.isGameOver(), false)

  world.loseLife(2)
  assert.equal(world.getLives(), 0)
  assert.equal(world.isGameOver(), true)
  assert.equal(world.hud.gameOver?.success, false)
})

test('countdown timer: startTimer, updateHud, timeout triggers game over', () => {
  const world = createWorld()
  world.startTimer(10)
  assert.equal(world.hud.timer, 10)
  assert.equal(world.isGameOver(), false)

  world.updateHud(4)
  assert.equal(world.hud.timer, 6)
  assert.equal(world.isGameOver(), false)

  world.updateHud(6)
  assert.equal(world.hud.timer, 0)
  assert.equal(world.isGameOver(), true)
  assert.equal(world.hud.gameOver?.message, '時間到！')
})

test('game over stops velocities and restart click triggers callback', () => {
  const world = createWorld()
  const cat = world.addSprite('貓', null, 100, 100, 32)
  cat.velocityX = 100
  cat.velocityY = 100

  world.setGameOver('過關！', true)
  assert.equal(world.isGameOver(), true)
  assert.equal(world.hud.gameOver?.success, true)
  assert.equal(cat.velocityX, 0)
  assert.equal(cat.velocityY, 0)

  let restarted = false
  world.onRestart = () => { restarted = true }

  // Click on restart button
  const b = world.restartButtonBounds
  assert.ok(b, 'restartButtonBounds should be defined')
  const result = world.clickAt(b.x + b.w / 2, b.y + b.h / 2)
  assert.equal(result?.type, 'restart')
  assert.equal(restarted, true)
})

test('world.clear resets all HUD and game over states', () => {
  const world = createWorld()
  world.setScore(50)
  world.setLives(2)
  world.startTimer(20)
  world.setGameOver('結束', false)

  world.clear()
  assert.equal(world.hud.score, null)
  assert.equal(world.hud.lives, null)
  assert.equal(world.hud.timer, null)
  assert.equal(world.hud.gameOver, null)
  assert.equal(world.isGameOver(), false)
})
