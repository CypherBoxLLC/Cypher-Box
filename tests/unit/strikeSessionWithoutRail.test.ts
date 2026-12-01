/**
 * A Strike session saved by a version that had the rail, loaded by an iOS
 * build made without it (services/buildFlavor).
 *
 * That build has no Strike card, no sign-in and no sign-out button, so a
 * session left in the store would be a card nobody can open or remove. The
 * store signs it out as it loads: no screen ever reads it as connected, and
 * the token is written out of storage. The user's threshold settings are
 * kept, as on any Strike sign-out, and CoinOS and the rest are untouched.
 * The balance itself is with Strike.
 *
 * A build with the rail loads the same saved state as it is.
 */

export {};

const SAVED_TOKEN = 'saved-strike-access-token';

const savedState = () => ({
    state: {
        isStrikeAuth: true,
        strikeToken: SAVED_TOKEN,
        strikeMe: { username: 'someone' },
        strikeUser: [{ currency: 'BTC', available: '0.00150000' }, { currency: 'USD', available: '12.00' }],
        strikeCurrency: 'EUR',
        matchedRateStrike: 97000,
        allBTCWallets: ['COINOS', 'STRIKE'],
        reserveStrikeAmount: 250000,
        withdrawStrikeThreshold: 2000000,
        isAuth: true,
        user: 'coinos-user',
    },
    version: 1,
});

type Load = { strikeInBuild: boolean; saved?: ReturnType<typeof savedState> | null };

async function loadStore({ strikeInBuild, saved = savedState() }: Load) {
    jest.resetModules();
    const written: string[] = [];
    jest.doMock('../../src/services/buildFlavor', () => ({
        __esModule: true,
        isStrikeInBuild: () => strikeInBuild,
        strikeCopy: <T,>(withStrike: T, withoutStrike: T) => (strikeInBuild ? withStrike : withoutStrike),
    }));
    jest.doMock('../../src/stores/storageService', () => ({
        __esModule: true,
        getStorage: async () => ({}),
        getItem: async () => (saved ? JSON.stringify(saved) : null),
        setItem: async (_name: string, value: string) => {
            written.push(value);
        },
        removeItem: async () => undefined,
    }));
    const useAuthStore = require('../../src/stores/authStore').default;
    await useAuthStore.persist.rehydrate();
    // let the write that follows the load reach storage
    await new Promise(resolve => setImmediate(resolve));
    return { useAuthStore, written };
}

afterEach(() => {
    jest.resetModules();
});

describe('a saved Strike session in a build without the Strike rail', () => {
    it('is signed out as the store loads', async () => {
        const { useAuthStore } = await loadStore({ strikeInBuild: false });
        const s = useAuthStore.getState();
        expect(s.isStrikeAuth).toBeFalsy();
        expect(s.strikeToken).toBeNull();
        expect(s.strikeMe).toBeNull();
        expect(s.strikeUser).toBeNull();
        expect(s.strikeCurrency).toBe('USD');
        expect(s.matchedRateStrike).toBe(0);
        expect(s.allBTCWallets).toEqual(['COINOS']);
    });

    it('never shows the session as connected to a subscriber, not even for a moment', async () => {
        jest.resetModules();
        jest.doMock('../../src/services/buildFlavor', () => ({ __esModule: true, isStrikeInBuild: () => false }));
        jest.doMock('../../src/stores/storageService', () => ({
            __esModule: true,
            getStorage: async () => ({}),
            getItem: async () => JSON.stringify(savedState()),
            setItem: async () => undefined,
            removeItem: async () => undefined,
        }));
        const useAuthStore = require('../../src/stores/authStore').default;
        const seen: unknown[] = [];
        useAuthStore.subscribe((state: { isStrikeAuth: unknown; strikeToken: unknown }) => {
            seen.push(state.isStrikeAuth, state.strikeToken);
        });
        await useAuthStore.persist.rehydrate();
        expect(seen.length).toBeGreaterThan(0);
        expect(seen).not.toContain(true);
        expect(seen).not.toContain(SAVED_TOKEN);
    });

    it('takes the token out of storage too', async () => {
        const { written } = await loadStore({ strikeInBuild: false });
        expect(written.length).toBeGreaterThan(0);
        const last = written[written.length - 1];
        expect(last).not.toContain(SAVED_TOKEN);
        const { state } = JSON.parse(last);
        expect(state.strikeToken).toBeNull();
        expect(state.strikeMe).toBeNull();
        expect(state.strikeUser).toBeNull();
        expect(state.allBTCWallets).toEqual(['COINOS']);
    });

    it('keeps the threshold settings, and everything that is not Strike', async () => {
        const { useAuthStore } = await loadStore({ strikeInBuild: false });
        const s = useAuthStore.getState();
        expect(s.reserveStrikeAmount).toBe(250000);
        expect(s.withdrawStrikeThreshold).toBe(2000000);
        expect(s.isAuth).toBe(true);
        expect(s.user).toBe('coinos-user');
    });

    it('does nothing when no Strike session was saved', async () => {
        const saved = savedState();
        Object.assign(saved.state, {
            isStrikeAuth: false, strikeToken: null, strikeMe: null, strikeUser: null, allBTCWallets: ['COINOS'],
        });
        const { useAuthStore, written } = await loadStore({ strikeInBuild: false, saved });
        expect(useAuthStore.getState().isAuth).toBe(true);
        expect(useAuthStore.getState().allBTCWallets).toEqual(['COINOS']);
        expect(written).toEqual([]);
    });

    it('does nothing on a first launch with an empty store', async () => {
        const { useAuthStore } = await loadStore({ strikeInBuild: false, saved: null });
        expect(useAuthStore.getState().isStrikeAuth).toBeFalsy();
        expect(useAuthStore.getState().strikeToken).toBeNull();
    });
});

describe('a saved Strike session in a build with the Strike rail', () => {
    it('loads as it was saved', async () => {
        const { useAuthStore, written } = await loadStore({ strikeInBuild: true });
        const s = useAuthStore.getState();
        expect(s.isStrikeAuth).toBe(true);
        expect(s.strikeToken).toBe(SAVED_TOKEN);
        expect(s.strikeMe).toEqual({ username: 'someone' });
        expect(s.strikeCurrency).toBe('EUR');
        expect(s.allBTCWallets).toEqual(['COINOS', 'STRIKE']);
        expect(written).toEqual([]);
    });
});
