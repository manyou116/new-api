/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { createInstance } from 'i18next'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

// The shared test setup pins its singleton to English. Start each page load
// with a fresh instance so the actual browser detector picks the language.
async function loadConsoleLanguage() {
  vi.resetModules()
  vi.doMock('i18next', () => ({ default: createInstance() }))
  return (await import('../config')).default
}

beforeEach(() => {
  localStorage.removeItem('i18nextLng')
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('en-US')
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US', 'fr-FR'])
})

afterEach(() => {
  vi.doUnmock('i18next')
  localStorage.removeItem('i18nextLng')
  vi.restoreAllMocks()
})

test('starts in Simplified Chinese independently of browser language', async () => {
  const language = await loadConsoleLanguage()
  expect(language.resolvedLanguage).toBe('zhCN')
  expect(language.t('Settings')).toBe('设置')
  expect(document.documentElement.lang).toBe('zh-CN')
})

test('preserves the language selected in the console after reload', async () => {
  const language = await loadConsoleLanguage()
  await language.changeLanguage('en')
  expect(document.documentElement.lang).toBe('en')
  expect(localStorage.getItem('i18nextLng')).toBe('en')
  const reloaded = await loadConsoleLanguage()
  expect(reloaded).not.toBe(language)
  expect(reloaded.resolvedLanguage).toBe('en')
  expect(document.documentElement.lang).toBe('en')
})

test.each([
  ['zh-TW', 'zhTW', 'zh-TW'],
  ['fr-CA', 'fr', 'fr'],
  ['unsupported', 'zhCN', 'zh-CN'],
])(
  'resolves a saved %s preference before rendering',
  async (saved, expected, locale) => {
    localStorage.setItem('i18nextLng', saved)
    const language = await loadConsoleLanguage()
    expect(language.resolvedLanguage).toBe(expected)
    expect(document.documentElement.lang).toBe(locale)
  }
)
