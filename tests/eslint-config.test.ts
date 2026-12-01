import { describe, expect, test } from 'bun:test'
import { ESLint } from 'eslint'
import { join } from 'node:path'

const ROOT = process.cwd()

describe('ESLint repository hygiene', () => {
  test('ignores local Playwright captures but still lints application source', async () => {
    const eslint = new ESLint({ cwd: ROOT })

    expect(await eslint.isPathIgnored(join(ROOT, '.shots', 'capture-helper.cjs'))).toBe(true)
    expect(await eslint.isPathIgnored(join(ROOT, 'src', 'lib', 'auth.ts'))).toBe(false)
  })
})
