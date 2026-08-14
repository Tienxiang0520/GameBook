// ── 錯誤訊息翻譯（中文、講人話、附修法）──

export function errorText(err, pyodide = null) {
  const direct = [err?.message, err?.stack, err]
    .map((value) => String(value ?? '').trim())
    .find(Boolean)
  let raw = direct || ''
  try {
    const pyExc = String(pyodide?.runPython?.(`
import sys as _gb_sys
import traceback as _gb_traceback
"".join(_gb_traceback.format_exception(_gb_sys.last_exc)) if _gb_sys.last_exc else ""
`) || '')
    if (pyExc) raw = pyExc
  } catch {}

  const lines = raw.split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.includes('pyodide.setDebug') && !l.includes('For more information about the cause'))
  return lines.join('\n')
}

export function translateError(err, pyodide = null) {
  const msg = errorText(err, pyodide)
  if (/迴圈執行次數過多|無窮迴圈/.test(msg)) return '迴圈執行次數過多（超過 100,000 次），可能陷入無窮迴圈了！請檢查 while 或 for 條件。'
  if (/等待\(\) 的秒數必須是 0 或正數/.test(msg)) return '等待() 的秒數必須是 0 或正數，例如：等待(0.5)'
  if (/開始倒數\(\) 的秒數必須大於 0/.test(msg)) return '開始倒數() 的秒數必須大於 0，例如：開始倒數(30)'
  if (/設定生命\(\) 的數量必須是 0 或正整數/.test(msg)) return '設定生命() 的數量必須是 0 或正整數，例如：設定生命(3)'
  if (/扣生命\(\) 的數量必須是 0 或正整數/.test(msg)) return '扣生命() 的數量必須是 0 或正整數，例如：扣生命(1)'
  if (/說\(\) 的秒數必須是 0 或正數/.test(msg)) return '說() 的秒數必須是 0 或正數，例如：貓.說("你好！", 秒數=2)'
  if (/隨機數\(\) 的範圍必須/.test(msg)) return '隨機數() 的範圍必須是數字，例如：隨機數(1, 10)'
  if (/速度必須是數字|speed must be a number/.test(msg)) return '速度必須是數字，例如：貓.使用方向鍵(速度=180)'
  if (/使用按鍵.*缺少|use_keys.*missing/.test(msg)) return '自訂按鍵需傳入左、右、上、下四個按鍵，例如：貓.使用按鍵("a", "d", "w", "s", 速度=180)'

  // v1.4 舊版遷移提示
  if (/AttributeError: .* has no attribute 'is_clicked'/.test(msg)) return '英文點擊語法已改成 .clicked()，例如：if start.clicked():'
  if (/AttributeError:[\s\S]*(內容|數值|選擇)/.test(msg)) return 'v1.5 已拆分 UI 讀寫語法：使用 .取得內容()／.設定內容()、.取得數值()／.設定數值() 或 .取得選項()'
  if (/AttributeError:[\s\S]*已勾選/.test(msg)) return '中文勾選狀態語法已改成 .是否勾選()，例如：if 音效開關.是否勾選():'
  if (/AttributeError:\s*大小\s*$/m.test(msg) || /has no attribute ['"]大小['"]/.test(msg)) return '中文大小設定語法已改成 .設定大小()，例如：按鈕元件.設定大小(200, 60)'
  if (/AttributeError:[\s\S]*selected/.test(msg)) return '英文選項讀取語法已改成 .get_selected()，例如：level = difficulty.get_selected()'
  if (/AttributeError/.test(msg) && /(移除|消滅|銷毀|remove|destroy)/.test(msg)) return '刪除物件現在統一使用 .刪除()；英文請使用 .delete()'
  if (/NameError: name '(刪除|移除|消滅|銷毀|delete|remove|destroy)' is not defined/.test(msg)) return '請把物件寫在前面：金幣.刪除()；英文寫成 coin.delete()'

  // 取得/設定方法誤用
  if (/takes 0 positional arguments but 1 was given/.test(msg) && /(取得|get_)/.test(msg)) {
    return '取得方法不能傳入參數！如果要修改請改用 設定內容() 或 設定數值()'
  }

  // 對 None / 已刪除物件操作
  if (/AttributeError: 'NoneType' object has no attribute/.test(msg)) {
    return '這個角色可能不存在或已經被刪除了！請檢查是否有先建立角色，或變數名稱是否打錯。'
  }

  // 冒號缺失
  if (/SyntaxError: expected ':'/.test(msg) || (/SyntaxError/.test(msg) && /(expected ':'|缺少冒號)/.test(msg))) {
    return '少了冒號！在 if、def、for 或 while 的那一行最後面要記得加上冒號（:）喔！'
  }

  // 縮排錯誤
  if (/IndentationError: expected an indented block/.test(msg)) {
    return '縮排怪怪的！在 if、def、for 或 while 下面那一行要往前空 4 個空格（按一下 Tab 鍵）'
  }
  if (/IndentationError: unexpected indent/.test(msg)) {
    return '多空了空格！請檢查這行開頭是不是不小心多按到了空格或 Tab 鍵'
  }
  if (/IndentationError: unindent does not match/.test(msg)) {
    return '縮排沒有對齊！請檢查前後行的空格數是不是不一樣'
  }
  if (/IndentationError/.test(msg)) return '縮排怪怪的！if 和 def 下面的程式要往前空 4 格'

  // 等號賦值誤用
  if (/SyntaxError.*cannot assign to/i.test(msg)) {
    return '在 if 條件裡面檢查「是不是等於」要用兩個等於（==），例如：if 分數 == 10:'
  }

  let keyword = msg.match(/got an unexpected keyword argument ['"]([^'"]+)['"]/)
  if (keyword) return `沒有「${keyword[1]}」這個命名參數！中文角色使用 x、y、大小；English sprite 使用 x、y、size`
  let m = msg.match(/NameError: name '([^']+)' is not defined/)
  if (m) return `找不到「${m[1]}」！檢查拼字，或先建立它（例：${m[1]} = 角色("名字")）`
  m = msg.match(/unmatched '\)'/)
  if (m) return '括號沒配對！每個 ( 都要有一個對應的 )'
  if (/was never closed|unexpected EOF|unmatched '\('/.test(msg)) return '括號沒關起來！每個 ( 都要有一個對應的 )'
  m = msg.match(/AttributeError: '([^']+)' object has no attribute '([^']+)'/)
  if (m) return `「${m[1]}」沒有「${m[2]}」這個功能！角色可用：往右、往左、往上、往下、持續往右、持續往左、持續往上、持續往下、停止移動、使用方向鍵、使用按鍵、留在畫面內、碰到邊緣就反彈、設定位置、取得X、取得Y、跳、顏色、被點擊、隱藏、出現、刪除、碰到、碰到哪一個、碰到就刪除、碰到時、點擊時；文字與 UI 可用：取得內容、設定內容、取得數值、設定數值、取得選項、是否勾選、設定勾選、設定位置、設定大小、顏色、隱藏、出現、刪除、點擊時`
  m = msg.match(/TypeError: '([^']+)' object is not callable/)
  if (m) return `「${m[1]}」不是可以呼叫的函式，檢查是不是少打了括號或變數名稱重複`
  if (/SyntaxError/.test(msg)) return '寫法有點不對。檢查：是不是打到全形符號（（），，）？還是少了冒號（:）？'
  const fallback = msg.split('\n').filter(Boolean).pop() || msg
  return '出錯了：' + fallback
}
