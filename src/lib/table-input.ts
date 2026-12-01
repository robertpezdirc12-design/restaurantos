/** Shared request validation for table identity and floor-plan coordinates. */
const POSTGRES_INT_MAX = 2_147_483_647
const TABLE_CAPACITY_MIN = 1
const TABLE_CAPACITY_MAX = 30

function numericInput(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  if (typeof value === 'string' && value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** Positive PostgreSQL `Int` range; decimals/NaN/Infinity are rejected. */
export function parseTableNumber(value: unknown): number | null {
  const parsed = numericInput(value)
  return parsed !== null && Number.isInteger(parsed) && parsed >= 1 && parsed <= POSTGRES_INT_MAX
    ? parsed
    : null
}

/** Table capacity is bounded consistently for both create and update routes. */
export function parseTableCapacity(value: unknown): number | null {
  const parsed = numericInput(value)
  return parsed !== null && Number.isInteger(parsed) && parsed >= TABLE_CAPACITY_MIN && parsed <= TABLE_CAPACITY_MAX
    ? parsed
    : null
}

/** Finite numeric floor-plan coordinate; keep the stored unit (px or percent). */
export function parseTableCoordinate(value: unknown): number | null {
  return numericInput(value)
}
