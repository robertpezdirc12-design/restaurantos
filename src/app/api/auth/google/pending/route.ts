import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { createToken, verifyToken } from '@/lib/auth'
import { roleToUI } from '@/lib/map'
import { fail, ok } from '@/lib/api'
import { roleRequiresMfa, mfaEnforcementActive, MFA_ENROLLMENT_ONLY_HOURS } from '@/lib/mfa'
import { resolvePermissions } from '@/lib/permissions'

/**
 * Google prijava — MOST do enrollment-only koraka (v1.310.0).
 *
 * Callback za privilegiran račun brez MFA (enforcement aktiven) nastavi
 * ro_gpending piškotek in preusmeri na /?auth=google_enroll. Stran pokliče
 * TO pot in dobi enrollment-only žeton (1 h, v1.94 #31) + prikazni podatki
 * za začetek vpisa TOTP — identično PIN poti, le da prvi faktor ni bil PIN
 * ampak Google.
 *
 * Politika se preverja SVEŽO iz DB ob vsakem klicu (pending žeton je samo
 * identiteta, ne dovoljenje); če med tem ni več potrebna, pot vrne409 in
 * stran pošlje nazaj na prijavo.
 */

const PENDING_COOKIE = 'ro_gpending'

export async function GET(req: NextRequest) {
  const pending = req.cookies.get(PENDING_COOKIE)?.value
  if (!pending) return fail('Prijava z Google se je iztekla. Poskusite znova.', 401)
  const payload = verifyToken(pending)
  if (!payload || payload.sub === 'bootstrap') return fail('Prijava z Google se je iztekla. Poskusite znova.', 401)

  const employee = await db.employee.findUnique({
    where: { id: payload.sub },
    select: {
      id: true, name: true, email: true, role: true, status: true, locationId: true,
      sessionVersion: true, permissionOverrides: true, mfaEnabled: true,
    },
  })
  if (!employee || employee.status !== 'active') return fail('Račun je deaktiviran.', 401)
  if (payload.sv !== employee.sessionVersion) return fail('Prijava z Google se je iztekla. Poskusite znova.', 401)

  const mfaMandatory = roleRequiresMfa(employee.role) && !employee.mfaEnabled
  if (!(mfaEnforcementActive() && mfaMandatory)) {
    // Politika se je spremenila (npr. MFA medtem omogočena ali enforcement
    // izklopljen) — enrollment ni več smiselen; stran pošlje nazaj na prijavo.
    return fail('Vpis MFA ni več potreben — prijavite se znova.', 409)
  }

  const enrollToken = createToken(
    {
      sub: employee.id,
      name: employee.name,
      role: roleToUI(employee.role),
      loc: employee.locationId,
      sv: employee.sessionVersion,
      mfaEnrollOnly: true,
    },
    MFA_ENROLLMENT_ONLY_HOURS,
  )

  const res = ok({
    token: enrollToken,
    employee: {
      id: employee.id,
      name: employee.name,
      email: employee.email,
      role: roleToUI(employee.role),
      locationId: employee.locationId,
      permissions: resolvePermissions(employee.role, employee.permissionOverrides),
    },
    mfaEnrollmentRequired: true,
  })
  // enkratna poraba pending piškotka (žeton živi naprej samo v odgovoru)
  res.cookies.set({ name: PENDING_COOKIE, value: '', path: '/api/auth/google', maxAge: 0 })
  return res
}