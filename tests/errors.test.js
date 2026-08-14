import test from 'node:test'
import assert from 'node:assert/strict'

import { translateError } from '../src/errors.js'

test('translateError recognizes missing colon in Python syntax', () => {
  const err = new Error('SyntaxError: expected \':\'')
  assert.equal(translateError(err), '少了冒號！在 if、def、for 或 while 的那一行最後面要記得加上冒號（:）喔！')
})

test('translateError recognizes indentation errors', () => {
  const blockErr = new Error('IndentationError: expected an indented block after \'if\' statement')
  assert.equal(translateError(blockErr), '縮排怪怪的！在 if、def、for 或 while 下面那一行要往前空 4 個空格（按一下 Tab 鍵）')

  const unindentErr = new Error('IndentationError: unindent does not match any outer indentation level')
  assert.equal(translateError(unindentErr), '縮排沒有對齊！請檢查前後行的空格數是不是不一樣')

  const unexpectedErr = new Error('IndentationError: unexpected indent')
  assert.equal(translateError(unexpectedErr), '多空了空格！請檢查這行開頭是不是不小心多按到了空格或 Tab 鍵')
})

test('translateError recognizes v1.4 deprecated APIs and guides to v1.5', () => {
  const clickErr = new Error("AttributeError: 'MockSprite' object has no attribute 'is_clicked'")
  assert.equal(translateError(clickErr), '英文點擊語法已改成 .clicked()，例如：if start.clicked():')

  const contentErr = new Error("AttributeError: 'MockInput' object has no attribute '內容'")
  assert.equal(translateError(contentErr), 'v1.5 已拆分 UI 讀寫語法：使用 .取得內容()／.設定內容()、.取得數值()／.設定數值() 或 .取得選項()')

  const checkedErr = new Error("AttributeError: 'MockCheckbox' object has no attribute '已勾選'")
  assert.equal(translateError(checkedErr), '中文勾選狀態語法已改成 .是否勾選()，例如：if 音效開關.是否勾選():')

  const sizeErr = new Error("AttributeError: 'MockText' object has no attribute '大小'")
  assert.equal(translateError(sizeErr), '中文大小設定語法已改成 .設定大小()，例如：按鈕元件.設定大小(200, 60)')

  const removeErr = new Error("AttributeError: 'MockSprite' object has no attribute '移除'")
  assert.equal(translateError(removeErr), '刪除物件現在統一使用 .刪除()；英文請使用 .delete()')
})

test('translateError recognizes infinite loop and runtime guard', () => {
  const loopErr = new Error('RuntimeError: ⚠️ 迴圈執行次數過多（超過 100,000 次），可能陷入無窮迴圈了！請檢查 while 或 for 條件。')
  assert.equal(translateError(loopErr), '迴圈執行次數過多（超過 100,000 次），可能陷入無窮迴圈了！請檢查 while 或 for 條件。')
})

test('translateError recognizes unknown variable name', () => {
  const nameErr = new Error("NameError: name '小鳥' is not defined")
  assert.equal(translateError(nameErr), '找不到「小鳥」！檢查拼字，或先建立它（例：小鳥 = 角色("名字")）')
})
