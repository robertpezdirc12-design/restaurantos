import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = process.cwd()
const TEST_ROOT = join(ROOT, 'tests')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith('.ts') ? [path] : []
  })
}

describe('Prisma test-fixture cleanup contracts', () => {
  test('Payment cleanup uses its Check relation, not a removed orderId field', () => {
    const schema = readFileSync(join(ROOT, 'prisma/schema.prisma'), 'utf8')
    const payment = schema.match(/model Payment\s*\{([\s\S]*?)\n\}/)?.[1]
    expect(payment).toBeDefined()
    expect(payment).toMatch(/^\s*checkId\s+String/m)
    expect(payment).not.toMatch(/^\s*orderId\s+/m)

    const staleCleanups = sourceFiles(TEST_ROOT).flatMap((file) => {
      const source = readFileSync(file, 'utf8')
      return /db\.payment\.deleteMany\(\s*\{\s*where:\s*\{\s*orderId\b/s.test(source) ? [file] : []
    })
    expect(staleCleanups).toEqual([])
  })
})
