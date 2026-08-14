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

test('sprite.說 sets persistent speech when seconds is omitted', () => {
  const world = createWorld()
  const cat = world.addSprite('貓', null, 100, 100, 32)

  cat.說('你好！')
  assert.equal(cat.speech?.text, '你好！')
  assert.equal(cat.speech?.remaining, null)

  world.updateSpeech(10)
  assert.equal(cat.speech?.text, '你好！')
})

test('sprite.說 with duration automatically clears speech after time elapsed', () => {
  const world = createWorld()
  const cat = world.addSprite('貓', null, 100, 100, 32)

  cat.說('抓到金幣了！', 2)
  assert.equal(cat.speech?.text, '抓到金幣了！')
  assert.equal(cat.speech?.remaining, 2)

  world.updateSpeech(1)
  assert.equal(cat.speech?.text, '抓到金幣了！')
  assert.ok(Math.abs(cat.speech.remaining - 1) < 0.001)

  world.updateSpeech(1.1)
  assert.equal(cat.speech, null)
})

test('sprite.停止說話 immediately clears speech', () => {
  const world = createWorld()
  const cat = world.addSprite('貓', null, 100, 100, 32)

  cat.說('哈囉！')
  assert.equal(cat.speech?.text, '哈囉！')

  cat.停止說話()
  assert.equal(cat.speech, null)
})

test('sprite.say and sprite.stop_saying work identically in English', () => {
  const world = createWorld()
  const dog = world.addSprite('狗', null, 200, 200, 32)

  dog.say('Hello!', 1.5)
  assert.equal(dog.speech?.text, 'Hello!')
  assert.equal(dog.speech?.remaining, 1.5)

  dog.stop_saying()
  assert.equal(dog.speech, null)
})

test('sprite.說 rejects invalid duration values', () => {
  const world = createWorld()
  const cat = world.addSprite('貓', null, 100, 100, 32)

  assert.throws(() => cat.說('文字', -1), /說\(\) 的秒數必須是 0 或正數/)
  assert.throws(() => cat.說('文字', 'invalid'), /說\(\) 的秒數必須是 0 或正數/)
})
