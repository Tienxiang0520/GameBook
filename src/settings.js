// src/settings.js — 設定狀態（第 10 步建立，第 20 步做 UI）
const KEY = 'gamebook:settings'
const DEFAULTS = {
  fps: 30,        // 更新速度：60 / 30 / 15
  volume: 1,      // 音量 0~1
  autosave: true, // 自動存檔
}

function load() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }
  } catch {
    return { ...DEFAULTS }
  }
}

const state = load()

export function getSettings() {
  return state
}

export function setSetting(key, value) {
  state[key] = value
  try {
    localStorage.setItem(KEY, JSON.stringify(state))
  } catch {
    // localStorage 滿了就先忽略
  }
}
