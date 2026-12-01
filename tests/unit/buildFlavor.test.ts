/**
 * The iOS build flavor: with the Strike rail, or without it.
 *
 * The flavor is the CypherStrikeRail value Xcode writes into Info.plist when
 * the app is built, handed to JS by the CypherStorefront native module as the
 * constant `strikeRail`. Only the exact value "enabled" puts the rail in the
 * build; anything else, or nothing at all, leaves it out.
 *
 * In a build without the rail isStrikeAllowed() is false in every country,
 * including in dev builds, whose bypass otherwise shows Strike everywhere.
 * A build with the rail behaves as before: those cases are the existing ones
 * in strikeRegionGate.test.ts and regionGateReactivity.test.ts, which now
 * state the flavor. Android has one flavor and is unchanged: its cases in
 * androidRegionGate.test.ts run without any flavor marker.
 */

export {};

const DEV_BEFORE = (global as any).__DEV__;

type Setup = {
    os: 'ios' | 'android' | 'web';
    /** NativeModules.CypherStorefront; undefined = the module is absent. */
    storefrontModule?: unknown;
    /** NativeModules.CypherRegionSignals constants (Android). */
    androidSignals?: unknown;
    /** Device region; null = unreadable. */
    region?: string | null;
};

function load({ os, storefrontModule, androidSignals, region = 'US' }: Setup) {
    jest.resetModules();
    jest.doMock('react-native', () => ({
        Platform: { OS: os },
        NativeModules: { CypherStorefront: storefrontModule, CypherRegionSignals: androidSignals },
    }));
    jest.doMock('react-native-localize', () => ({
        getCountry: () => {
            if (region === null) throw new Error('bridge unavailable');
            return region;
        },
        getLocales: () => {
            throw new Error('bridge unavailable');
        },
    }));
    return {
        flavor: require('../../src/services/buildFlavor'),
        gate: require('../../src/services/featureFlags'),
    };
}

/** An iOS build's native module: its storefront, and its flavor marker when it has one. */
const iosModule = (storefront: string | null, strikeRail?: unknown) => ({
    countryCode: storefront,
    getCountryCode: async () => storefront,
    ...(strikeRail === undefined ? {} : { strikeRail }),
});

beforeEach(() => {
    (global as any).__DEV__ = false;
});

afterEach(() => {
    (global as any).__DEV__ = DEV_BEFORE;
    jest.resetModules();
});

describe('isStrikeInBuild on iOS', () => {
    it('is true only for the exact marker "enabled"', () => {
        expect(load({ os: 'ios', storefrontModule: iosModule('USA', 'enabled') }).flavor.isStrikeInBuild()).toBe(true);
    });

    it('is false with no marker: the key missing from Info.plist comes through as null', () => {
        expect(load({ os: 'ios', storefrontModule: iosModule('USA') }).flavor.isStrikeInBuild()).toBe(false);
        expect(load({ os: 'ios', storefrontModule: iosModule('USA', null) }).flavor.isStrikeInBuild()).toBe(false);
    });

    it('is false for an empty or any other value', () => {
        for (const marker of ['', ' ', 'ENABLED', 'Enabled', 'enabled ', 'true', 'yes', '1', 'disabled', 'testflight', true, 1, {}, ['enabled']]) {
            expect(load({ os: 'ios', storefrontModule: iosModule('USA', marker) }).flavor.isStrikeInBuild()).toBe(false);
        }
    });

    it('is false when the native module is absent or cannot be read', () => {
        expect(load({ os: 'ios' }).flavor.isStrikeInBuild()).toBe(false);
        expect(load({ os: 'ios', storefrontModule: null }).flavor.isStrikeInBuild()).toBe(false);
        const throwing = {
            get strikeRail() {
                throw new Error('bridge unavailable');
            },
        };
        expect(load({ os: 'ios', storefrontModule: throwing }).flavor.isStrikeInBuild()).toBe(false);
    });

    it('reads the marker through getConstants() too', () => {
        const viaConstants = (strikeRail: unknown) => ({ getConstants: () => ({ countryCode: 'USA', strikeRail }) });
        expect(load({ os: 'ios', storefrontModule: viaConstants('enabled') }).flavor.isStrikeInBuild()).toBe(true);
        expect(load({ os: 'ios', storefrontModule: viaConstants(null) }).flavor.isStrikeInBuild()).toBe(false);
    });

    it('is fixed for the run: a later change to the module does not turn Strike on', () => {
        const mod: Record<string, unknown> = iosModule('USA');
        const { flavor, gate } = load({ os: 'ios', storefrontModule: mod });
        expect(flavor.isStrikeInBuild()).toBe(false);
        mod.strikeRail = 'enabled';
        expect(flavor.isStrikeInBuild()).toBe(false);
        expect(gate.isStrikeAllowed()).toBe(false);
    });
});

describe('isStrikeInBuild on Android', () => {
    it('is always true: Android has one flavor and no marker', () => {
        expect(load({ os: 'android' }).flavor.isStrikeInBuild()).toBe(true);
        expect(load({ os: 'android', storefrontModule: iosModule('USA') }).flavor.isStrikeInBuild()).toBe(true);
        expect(load({ os: 'android', storefrontModule: iosModule('USA', 'disabled') }).flavor.isStrikeInBuild()).toBe(true);
    });
});

describe('isStrikeInBuild on a platform that is neither', () => {
    it('needs the marker too: only Android goes without one', () => {
        expect(load({ os: 'web' }).flavor.isStrikeInBuild()).toBe(false);
        expect(load({ os: 'web', storefrontModule: iosModule('USA', 'enabled') }).flavor.isStrikeInBuild()).toBe(true);
        expect(load({ os: 'web', storefrontModule: iosModule('USA', 'enabled') }).flavor.buildFlavorTag()).toBe('');
    });
});

describe('an iOS build without the Strike rail', () => {
    it('hides Strike in every storefront on Strike\'s list, the United States included', () => {
        const { STRIKE_COUNTRIES } = load({ os: 'ios', storefrontModule: iosModule('USA') }).gate;
        expect(STRIKE_COUNTRIES.length).toBeGreaterThan(60);
        for (const [region, storefront] of STRIKE_COUNTRIES as [string, string][]) {
            for (const module of [iosModule(storefront), iosModule(storefront, null), iosModule(storefront, '')]) {
                expect(load({ os: 'ios', storefrontModule: module, region }).gate.isStrikeAllowed()).toBe(false);
            }
        }
        expect(load({ os: 'ios', storefrontModule: iosModule('USA'), region: 'US' }).gate.isStrikeAllowed()).toBe(false);
    });

    it('keeps Strike hidden in a dev build, whose bypass would otherwise show it', () => {
        (global as any).__DEV__ = true;
        expect(load({ os: 'ios', storefrontModule: iosModule('USA'), region: 'US' }).gate.isStrikeAllowed()).toBe(false);
        expect(load({ os: 'ios', storefrontModule: iosModule(null), region: null }).gate.isStrikeAllowed()).toBe(false);
        expect(load({ os: 'ios' }).gate.isStrikeAllowed()).toBe(false);
    });

    it('stays hidden when the storefront only arrives after launch', async () => {
        const { gate } = load({
            os: 'ios',
            storefrontModule: { countryCode: null, getCountryCode: async () => 'USA' },
            region: 'US',
        });
        expect(gate.isStrikeAllowed()).toBe(false);
        await gate.refreshStorefrontCountry();
        expect(gate.getStorefrontCountry()).toBe('USA');
        expect(gate.isStrikeAllowed()).toBe(false);
    });

    it('leaves the CoinOS gate as it is', () => {
        for (const marker of [undefined, 'enabled']) {
            const allowed = (storefront: string, region: string) =>
                load({ os: 'ios', storefrontModule: iosModule(storefront, marker), region }).gate.isCoinosAllowed();
            expect(allowed('USA', 'US')).toBe(true);
            expect(allowed('CAN', 'CA')).toBe(true);
            expect(allowed('DEU', 'DE')).toBe(false);
            expect(allowed('GBR', 'GB')).toBe(false);
        }
    });
});

describe('an iOS build with the Strike rail', () => {
    it('shows Strike where the region gate allows it, as before', () => {
        expect(load({ os: 'ios', storefrontModule: iosModule('USA', 'enabled'), region: 'US' }).gate.isStrikeAllowed()).toBe(true);
        expect(load({ os: 'ios', storefrontModule: iosModule('DEU', 'enabled'), region: 'DE' }).gate.isStrikeAllowed()).toBe(false);
        expect(load({ os: 'ios', storefrontModule: iosModule(null, 'enabled'), region: 'US' }).gate.isStrikeAllowed()).toBe(false);
    });

    it('keeps the dev bypass', () => {
        (global as any).__DEV__ = true;
        expect(load({ os: 'ios', storefrontModule: iosModule('GBR', 'enabled'), region: 'GB' }).gate.isStrikeAllowed()).toBe(true);
        expect(load({ os: 'ios', storefrontModule: iosModule(null, 'enabled'), region: null }).gate.isStrikeAllowed()).toBe(true);
    });
});

describe('Android, which has no flavor marker', () => {
    const US = { language: 'US', vendorRegion: null, sim: 'US', network: ['US'] };
    const DE = { language: 'DE', vendorRegion: null, sim: 'DE', network: ['DE'] };

    it('still decides Strike by the phone\'s country signals alone', () => {
        expect(load({ os: 'android', androidSignals: US }).gate.isStrikeAllowed()).toBe(true);
        expect(load({ os: 'android', androidSignals: DE }).gate.isStrikeAllowed()).toBe(false);
        expect(load({ os: 'android' }).gate.isStrikeAllowed()).toBe(false);
    });

    it('still bypasses the gate in dev builds', () => {
        (global as any).__DEV__ = true;
        expect(load({ os: 'android', androidSignals: DE }).gate.isStrikeAllowed()).toBe(true);
    });
});

describe('railsInBuild', () => {
    const rails = [{ id: 'strike' }, { id: 'coinos' }, { id: 'ark' }];

    it('drops the Strike entry in a build without the rail', () => {
        const { flavor } = load({ os: 'ios', storefrontModule: iosModule('USA') });
        expect(flavor.railsInBuild(rails)).toEqual([{ id: 'coinos' }, { id: 'ark' }]);
    });

    it('returns the list as it is in a build with the rail, and on Android', () => {
        expect(load({ os: 'ios', storefrontModule: iosModule('USA', 'enabled') }).flavor.railsInBuild(rails)).toEqual(rails);
        expect(load({ os: 'android' }).flavor.railsInBuild(rails)).toEqual(rails);
    });
});

describe('buildFlavorTag', () => {
    it('tags an iOS build made with the rail', () => {
        expect(load({ os: 'ios', storefrontModule: iosModule('USA', 'enabled') }).flavor.buildFlavorTag()).toBe(' + Strike');
    });

    it('is empty in an iOS build made without it, which names Strike nowhere', () => {
        expect(load({ os: 'ios', storefrontModule: iosModule('USA') }).flavor.buildFlavorTag()).toBe('');
        expect(load({ os: 'ios' }).flavor.buildFlavorTag()).toBe('');
    });

    it('is empty on Android, which has one flavor', () => {
        expect(load({ os: 'android' }).flavor.buildFlavorTag()).toBe('');
    });
});

describe('strikeCopy', () => {
    it('picks the wording for the build', () => {
        expect(load({ os: 'ios', storefrontModule: iosModule('USA', 'enabled') }).flavor.strikeCopy('with', 'without')).toBe('with');
        expect(load({ os: 'ios', storefrontModule: iosModule('USA') }).flavor.strikeCopy('with', 'without')).toBe('without');
        expect(load({ os: 'android' }).flavor.strikeCopy('with', 'without')).toBe('with');
    });
});
