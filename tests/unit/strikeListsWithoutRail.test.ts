/**
 * Lists that show every rail, greyed out when it is not connected, so the
 * user can see what they could connect. In an iOS build made without the
 * Strike rail (services/buildFlavor) there is no Strike to connect, so those
 * lists leave it out instead of greying it. A build with the rail lists it as
 * before.
 */

export {};

function mockFlavor(strikeInBuild: boolean) {
    jest.doMock('../../src/services/buildFlavor', () => ({
        __esModule: true,
        isStrikeInBuild: () => strikeInBuild,
        strikeCopy: <T,>(withStrike: T, withoutStrike: T) => (strikeInBuild ? withStrike : withoutStrike),
    }));
}

afterEach(() => {
    jest.resetModules();
});

describe('the exit funding sources', () => {
    function loadSources(strikeInBuild: boolean) {
        jest.resetModules();
        mockFlavor(strikeInBuild);
        return require('../../src/services/ark/exitFundingSources');
    }

    it('do not list Strike in a build without the rail, connected or not', () => {
        const { buildExitFundingSources } = loadSources(false);
        const ids = (state: object) => buildExitFundingSources(state).map((s: { id: string }) => s.id);
        expect(ids({})).toEqual(['coinos', 'hot-vault', 'cold-vault']);
        expect(ids({ strike: { connected: true, balanceSats: 50_000 } })).toEqual(['coinos', 'hot-vault', 'cold-vault']);
    });

    it('list Strike as before in a build with the rail', () => {
        const { buildExitFundingSources } = loadSources(true);
        const sources = buildExitFundingSources({ strike: { connected: true, balanceSats: 50_000 } });
        expect(sources.map((s: { id: string }) => s.id)).toEqual(['coinos', 'strike', 'hot-vault', 'cold-vault']);
        expect(sources[1]).toMatchObject({ id: 'strike', label: 'Strike', available: true, balanceSats: 50_000 });
        expect(buildExitFundingSources({})[1]).toMatchObject({ id: 'strike', available: false });
    });
});

describe('the Terms of Service section numbers', () => {
    function loadSections(strikeInBuild: boolean) {
        jest.resetModules();
        mockFlavor(strikeInBuild);
        return require('../../src/screens/TermOfService/sections');
    }

    it('are the written ones in a build with the rail', () => {
        const { tosSection } = loadSections(true);
        expect([1, 2, 3, 5, 18].map(tosSection)).toEqual([1, 2, 3, 5, 18]);
    });

    it('close the gap left by the Crypto Exchanges section in a build without it', () => {
        const { tosSection } = loadSections(false);
        expect([1, 3, 4, 5, 18].map(tosSection)).toEqual([1, 2, 3, 4, 17]);
    });
});

describe('the wording variants without Strike', () => {
    const en = require('../../loc/en.json');
    const ar = require('../../loc/ar.json');
    // The last number is how much shorter the variant may be. Three lose only
    // the name. The decoy note also goes from "accounts" to the one account
    // that is left, so it loses a little more.
    const pairs: [string, (l: any) => any, number][] = [
        ['help2', l => l.plausibledeniability, 30],
        ['stuck_body_2', l => l.cypherbox.ark.capsules_info, 16],
        ['exit_body_4', l => l.cypherbox.ark.capsules_info, 16],
        ['has_account', l => l.cypherbox.seed_signer.gate, 16],
    ];

    it.each(pairs)('%s has a variant that does not name Strike, in English and Arabic', (key, at, shorterBy) => {
        for (const language of [en, ar]) {
            const withStrike: string = at(language)[key];
            const withoutStrike: string = at(language)[`${key}_no_strike`];
            expect(withStrike).toMatch(/Strike/);
            expect(typeof withoutStrike).toBe('string');
            expect(withoutStrike).not.toMatch(/strike/i);
            expect(withoutStrike).toMatch(/Coin[Oo][Ss]/);
            // the same sentence, shorter by the mention and little else
            expect(withoutStrike.length).toBeLessThan(withStrike.length);
            expect(withStrike.length - withoutStrike.length).toBeLessThan(shorterBy);
        }
    });

    it('the decoy note speaks of the one account that is left', () => {
        expect(en.plausibledeniability.help2_no_strike).toContain(
            'Your CoinOS Lightning account will remain visible in both interfaces since it is a custodial account tied to your login.',
        );
        expect(ar.plausibledeniability.help2_no_strike).toContain('أما حساب البرق لدى CoinOS فسيبقى ظاهرًا في الواجهتين، لأنه حساب وصائي مرتبط بتسجيل دخولك.');
        // the rest of the note is the original, word for word
        const untouched = (text: string, from: string) => text.slice(0, text.indexOf(from));
        expect(untouched(en.plausibledeniability.help2_no_strike, 'Your CoinOS')).toBe(untouched(en.plausibledeniability.help2, 'Your Lightning'));
        expect(untouched(ar.plausibledeniability.help2_no_strike, 'أما حساب')).toBe(untouched(ar.plausibledeniability.help2, 'أما حسابات'));
    });
});
