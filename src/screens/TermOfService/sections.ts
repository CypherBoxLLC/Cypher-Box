import { isStrikeInBuild } from '@Cypher/services/buildFlavor';

/** "2. Crypto Exchanges", the one Terms of Service section that is about the Strike rail only. */
const EXCHANGES_SECTION = 2;

/**
 * The number a Terms of Service section shows in this build.
 *
 * A build made without the Strike rail (services/buildFlavor) leaves the
 * Crypto Exchanges section out, with the other passages that describe
 * Strike. The sections after it move up by one there, so the numbering has
 * no gap. `written` is the number in the full text. Used for the headings
 * and for references to a section, in both languages. The Privacy Policy
 * loses no whole section, so its numbers are written as they are.
 */
export function tosSection(written: number): number {
    return isStrikeInBuild() || written < EXCHANGES_SECTION ? written : written - 1;
}
