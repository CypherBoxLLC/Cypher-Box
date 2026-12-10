/**
 * USDT region gate.
 *
 * The USDT card settles its swaps through Flashnet Orchestra, so the
 * surface is hidden where Flashnet's Terms of Service refuse service, and
 * (while USDT_HIDDEN_IN_EEA_UK holds in featureFlags) in the EEA and the UK,
 * where the CoinOS rule already applies. An unreadable region fails CLOSED,
 * like the other gates.
 *
 * The iOS cases run without the CypherStorefront native module, so the
 * device region decides, as in coinosRegionGate.test.ts. The Android cases
 * feed the CypherRegionSignals constants, as in androidRegionGate.test.ts.
 */

export {};

const DEV_BEFORE = (global as any).__DEV__;

function loadIosGate(country: string | null) {
    jest.resetModules();
    jest.doMock('react-native-localize', () => ({
        getCountry: () => {
            if (country === null) throw new Error('bridge unavailable');
            return country;
        },
        getLocales: () => {
            throw new Error('bridge unavailable');
        },
    }));
    return require('../../src/services/featureFlags');
}

type Signals = { sim?: string | null; network?: string[]; language?: string | null; vendorRegion?: string | null };

function loadAndroidGate(constants: Signals | null) {
    jest.resetModules();
    jest.doMock('react-native', () => ({
        Platform: { OS: 'android' },
        NativeModules: {
            CypherRegionSignals: constants === null ? undefined : { getConstants: () => constants, getSignals: async () => constants },
        },
        AppState: { addEventListener: () => ({ remove: () => undefined }) },
    }));
    jest.doMock('react-native-localize', () => ({
        getCountry: () => 'US',
        getLocales: () => [{ countryCode: 'US' }],
    }));
    jest.doMock('react-native-mmkv', () => ({
        MMKV: class {
            getString() { return undefined; }

            set() { /* nothing kept between loads */ }
        },
    }));
    return require('../../src/services/featureFlags');
}

beforeEach(() => {
    (global as any).__DEV__ = false;
});

afterEach(() => {
    (global as any).__DEV__ = DEV_BEFORE;
    jest.resetModules();
});

describe('isUsdtAllowed on iOS (device region)', () => {
    it('bypasses the gate in dev builds so testers are not geo-blocked', () => {
        (global as any).__DEV__ = true;
        expect(loadIosGate('IR').isUsdtAllowed()).toBe(true);
    });

    it('hides USDT where Flashnet refuses service', () => {
        for (const country of ['CU', 'IR', 'KP', 'SY', 'BY', 'RU']) {
            expect(loadIosGate(country).isUsdtAllowed()).toBe(false);
        }
    });

    it('keeps Ukraine, whose occupied regions have no storefront of their own', () => {
        expect(loadIosGate('UA').isUsdtAllowed()).toBe(true);
    });

    it('hides USDT in the EEA and the UK, as the CoinOS rule does', () => {
        for (const country of ['DE', 'FR', 'NO', 'IS', 'LI', 'GB']) {
            expect(loadIosGate(country).isUsdtAllowed()).toBe(false);
        }
    });

    it('shows USDT everywhere else, including the regions the app is built for', () => {
        for (const country of ['US', 'CA', 'SA', 'EG', 'AE', 'JO', 'NG', 'TR', 'SV']) {
            expect(loadIosGate(country).isUsdtAllowed()).toBe(true);
        }
    });

    it('is case-insensitive about the region code', () => {
        expect(loadIosGate('ru').isUsdtAllowed()).toBe(false);
        expect(loadIosGate('sa').isUsdtAllowed()).toBe(true);
    });

    it('fails closed when the region cannot be read', () => {
        expect(loadIosGate(null).isUsdtAllowed()).toBe(false);
    });
});

describe('isUsdtAllowed on Android (phone signals)', () => {
    it('shows USDT on a phone placed in an allowed country', () => {
        expect(loadAndroidGate({ sim: 'SA', network: ['SA'], language: 'AR' }).isUsdtAllowed()).toBe(true);
    });

    it('hides USDT when any signal places the phone where Flashnet refuses service', () => {
        expect(loadAndroidGate({ sim: 'TR', network: ['RU'], language: 'US' }).isUsdtAllowed()).toBe(false);
        expect(loadAndroidGate({ sim: 'IR', network: [], language: 'US' }).isUsdtAllowed()).toBe(false);
    });

    it('hides USDT when any signal places the phone in the EEA or the UK', () => {
        expect(loadAndroidGate({ sim: 'US', network: ['DE'], language: 'US' }).isUsdtAllowed()).toBe(false);
        expect(loadAndroidGate({ sim: null, network: ['GB'], language: 'US' }).isUsdtAllowed()).toBe(false);
    });

    it('fails closed when no signal places the phone', () => {
        expect(loadAndroidGate({ sim: null, network: [], language: null }).isUsdtAllowed()).toBe(false);
        expect(loadAndroidGate(null).isUsdtAllowed()).toBe(false);
    });
});

describe('isUsdtAvailable and hotVaultFlowSteps', () => {
    function loadConfig(allowed: boolean) {
        jest.resetModules();
        jest.doMock('../../src/services/featureFlags', () => ({ isUsdtAllowed: () => allowed }));
        return require('../../src/services/tron/config');
    }

    it('adds the USDT step to the Hot Vault flow only where USDT is allowed', () => {
        const shown = loadConfig(true);
        expect(shown.isUsdtAvailable()).toBe(true);
        expect(shown.hotVaultFlowSteps()).toBe(4);
        const hidden = loadConfig(false);
        expect(hidden.isUsdtAvailable()).toBe(false);
        expect(hidden.hotVaultFlowSteps()).toBe(3);
    });
});
