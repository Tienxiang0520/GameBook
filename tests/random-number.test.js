import test from 'node:test'
import assert from 'node:assert/strict'

// Test the random integer helper logic used in PYTHON_BOOTSTRAP / game engine
function generateRandomNumber(min, max) {
  let a = Number(min)
  let b = Number(max)
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    throw new TypeError('random_number() ranges must be numbers')
  }
  a = Math.trunc(a)
  b = Math.trunc(b)
  if (a > b) [a, b] = [b, a]
  return Math.floor(Math.random() * (b - a + 1)) + a
}

test('random number generator stays within inclusive bounds', () => {
  for (let i = 0; i < 100; i++) {
    const val = generateRandomNumber(1, 10)
    assert.ok(val >= 1 && val <= 10, `Generated value ${val} is out of bounds [1, 10]`)
    assert.equal(Number.isInteger(val), true)
  }
})

test('random number generator handles single-value range', () => {
  for (let i = 0; i < 10; i++) {
    const val = generateRandomNumber(5, 5)
    assert.equal(val, 5)
  }
})

test('random number generator automatically swaps reversed bounds', () => {
  for (let i = 0; i < 100; i++) {
    const val = generateRandomNumber(10, 1)
    assert.ok(val >= 1 && val <= 10, `Generated value ${val} is out of bounds [1, 10] when reversed`)
    assert.equal(Number.isInteger(val), true)
  }
})

test('random number generator handles float conversion', () => {
  for (let i = 0; i < 50; i++) {
    const val = generateRandomNumber(1.8, 5.2)
    assert.ok(val >= 1 && val <= 5, `Generated value ${val} should be between 1 and 5`)
  }
})

test('random number generator rejects non-numeric inputs', () => {
  assert.throws(() => generateRandomNumber('abc', 10), /random_number\(\) ranges must be numbers/)
  assert.throws(() => generateRandomNumber(1, Infinity), /random_number\(\) ranges must be numbers/)
})
