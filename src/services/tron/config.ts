/**
 * Feature gate for Bitcoin to USDT swaps.
 *
 * Mirrors FEATURE_ARK_ENABLED in ../ark/config: one constant the screens and
 * the Home carousel read, so the whole surface can be pulled in a single edit
 * without unpicking the navigation or the store.
 *
 * There is no per-user switch: USDT comes with the Hot Vault, because its Tron
 * address is derived from the vault's phrase. This flag decides whether the
 * feature exists in the build at all, which covers the Home card, the line on
 * the Hot Vault card, and the step Hot Vault creation adds before Home.
 */

import { isUsdtAllowed } from '../featureFlags';

/** Whether the USDT surface is built into this app at all. */
export const FEATURE_USDT_ENABLED = true;

/**
 * Whether the USDT surface shows on this device: built in, and allowed where
 * the device is placed (see isUsdtAllowed in ../featureFlags). The screens and
 * the Home carousel read this, not the flag, so a phone in a country Flashnet
 * refuses sees no USDT at all. A component that reads it should call
 * useRegionGate() first, so a storefront or SIM read that arrives after the
 * first render re-evaluates it.
 */
export function isUsdtAvailable(): boolean {
    return FEATURE_USDT_ENABLED && isUsdtAllowed();
}

/**
 * Steps in the Hot Vault creation progress bar. The USDT screen after "Hot
 * Vault created!" makes it four where USDT is available; every screen of that
 * flow reads this, so the bar stays consistent from the first screen to the
 * last.
 */
export function hotVaultFlowSteps(): number {
    return isUsdtAvailable() ? 4 : 3;
}
