import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { PYTHON_BOOTSTRAP } from '../src/api.js'

function runPythonWithGuard(code) {
  const runnerScript = `
${PYTHON_BOOTSTRAP}

__gb_user_code = ${JSON.stringify(code)}
_gb_run_code(__gb_user_code)
`
  const result = spawnSync('python', ['-c', runnerScript], {
    encoding: 'utf-8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    timeout: 3000,
  })
  return result
}

test('normal loops complete successfully within iteration budget', () => {
  const code = `
total = 0
for i in range(100):
    total += i

count = 0
while count < 50:
    count += 1

assert total == 4950
assert count == 50
`
  const result = runPythonWithGuard(code)
  assert.equal(result.status, 0, result.stderr)
})

test('infinite while loop is intercepted by loop guard', () => {
  const code = `
while True:
    pass
`
  const start = Date.now()
  const result = runPythonWithGuard(code)
  const elapsed = Date.now() - start

  assert.notEqual(result.status, 0, 'infinite loop should be terminated with error')
  assert.ok(result.stderr.includes('迴圈執行次數過多'), 'error should mention loop iterations: ' + result.stderr)
  assert.ok(elapsed < 2000, 'guard should terminate loop rapidly')
})

test('while loop with forgotten increment is intercepted', () => {
  const code = `
i = 0
while i < 10:
    # forgot i += 1
    pass
`
  const result = runPythonWithGuard(code)
  assert.notEqual(result.status, 0)
  assert.ok(result.stderr.includes('迴圈執行次數過多'), 'stderr: ' + result.stderr)
})

test('nested loops work normally when bound is within limit', () => {
  const code = `
grid_count = 0
for r in range(10):
    for c in range(10):
        grid_count += 1

assert grid_count == 100
`
  const result = runPythonWithGuard(code)
  assert.equal(result.status, 0, result.stderr)
})
