'use client'

/**
 * v1.311.1 (revizija dashboard luknj — »filter posamezne lokacije«): skupni
 * kontekst izbranega lokacijskega filtra glave dashboarda (`viewLoc`).
 *
 * - `''` = vse lokacije (privzeto; centralne vloge vidijo svoj org obseg);
 * - kartice poročil ga berejo prek `useLocationFilter()` in pošljejo kot
 *   `?locationId=` (server prek locationParamScope prekriva s pravico —
 *   tuja lokacija = prazen rezultat, fail-closed);
 * - dashboard KPI/statistika ga je že uporabljala neposredno (`/api/dashboard?locationId=`).
 */
import { createContext, useContext } from 'react'

export const LocationFilterContext = createContext<string>('')

/** Izbrani locationId filtra ('' = vse lokacije). */
export function useLocationFilter(): string {
  return useContext(LocationFilterContext)
}
