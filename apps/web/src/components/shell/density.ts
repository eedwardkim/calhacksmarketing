import type { Density } from '@waggle/ui';

/** A display preference of this browser. It names nobody and nothing. */
export const DENSITY_COOKIE = 'wg_density';
const YEAR_S = 31_536_000;

export const densityCookie = (density: Density): string => `${DENSITY_COOKIE}=${density}; Path=/; Max-Age=${YEAR_S}; SameSite=Lax`;
