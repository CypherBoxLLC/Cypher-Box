/**
 * The new Bark Vault's seed screen draws the 12 words only after Reveal. Under the cover the grid holds numbered
 * placeholders of the same size, which a screen reader skips on both platforms, and the Reveal button stays within
 * its reach. After Reveal each word is drawn and read out in order.
 */

import React from 'react';
import { TouchableOpacity } from 'react-native';
import renderer, { act } from 'react-test-renderer';

import ArkSeedPhraseScreen from '../../src/screens/Account/ArkSeedPhraseScreen';
import loc from '../../loc';

const WORDS = ['zebra', 'kiwi', 'oxygen', 'vivid', 'quantum', 'jelly', 'ostrich', 'umbrella', 'walnut', 'gadget', 'fossil', 'nephew'];
const mockMnemonic = WORDS.join(' ');

jest.mock('@react-native-community/blur', () => {
    const { View } = require('react-native');
    return { BlurView: (props: any) => <View {...props} /> };
});
jest.mock('@react-navigation/native', () => ({ useRoute: () => ({ params: { mnemonic: mockMnemonic } }) }));
jest.mock('react-native-simple-toast', () => ({ show: jest.fn(), SHORT: 0, LONG: 1 }));
// the app's own Text, since it is what writes each text's label
jest.mock('@Cypher/component-library', () => {
    const { TouchableOpacity: Touchable } = require('react-native');
    const Text = jest.requireActual('../../src/component-library/Text').default;
    return {
        Text,
        ScreenLayout: ({ children }: any) => children,
        Button: ({ text, onPress }: any) => (
            <Touchable onPress={onPress}>
                <Text>{text}</Text>
            </Touchable>
        ),
    };
});
jest.mock('@Cypher/components', () => ({ HeaderWithLine: () => null }));
jest.mock('@Cypher/assets/images', () => ({ EyeVisible: 1 }));
jest.mock('@Cypher/helpers', () => ({ dispatchNavigate: jest.fn() }));
jest.mock('@Cypher/helpers/navigation', () => ({ dispatchReset: jest.fn() }));
jest.mock('@Cypher/services/ark', () => ({
    checkArkSeedKeychainConflict: jest.fn(),
    connectGoogleDrive: jest.fn(),
    createArkWallet: jest.fn(),
    getArkWalletHandle: jest.fn(),
    getSavedSafBackupFolder: jest.fn(async () => null),
    isGoogleDriveAvailable: jest.fn(() => true),
    isGoogleDriveConnected: jest.fn(async () => false),
    isICloudBackupAvailable: jest.fn(async () => false),
    messageForDriveError: jest.fn(),
    messageForSafError: jest.fn(),
    offersArkReset: jest.fn(),
    pickSafBackupFolder: jest.fn(),
    resetArkWalletState: jest.fn(),
    saveArkSeedToKeychain: jest.fn(),
    setArkBackgroundRefreshEnabled: jest.fn(),
    writeAndVerifyArkBackup: jest.fn(),
    writeArkBackupToTempFile: jest.fn(),
}));
jest.mock('@Cypher/stores/authStore', () => {
    const state = {
        allBTCWallets: [],
        FirstTimeArk: true,
        arkUseHotVaultSeed: false,
        setAllBTCWallets: jest.fn(),
        setArkAuth: jest.fn(),
        setArkWallet: jest.fn(),
        setFirstTimeArk: jest.fn(),
        setArkIosBackupReminderActive: jest.fn(),
    };
    const store: any = () => state;
    store.getState = () => state;
    store.persist = { hasHydrated: () => true };
    return { __esModule: true, default: store };
});
jest.mock('@Cypher/stores/eventLogStore', () => ({ recordEvent: jest.fn() }));
jest.mock('@Cypher/custom-hooks/useHideFromAppSwitcher', () => () => {});

type Node = renderer.ReactTestRendererJSON | string;
type Reader = 'ios' | 'android';

const PLACEHOLDER = /^\d+\. •+$/;

// Everything in the rendered tree: text, labels and test ids.
const drawn = (tree: renderer.ReactTestRenderer) => JSON.stringify(tree.toJSON());

// The seed words found in a piece of text (a list, so a failure names them without printing the tree).
const wordsIn = (text: string) => WORDS.filter(word => text.includes(word));

// What a screen reader reaches, in order: text and labels, without the subtrees each platform is told to skip
// (accessibilityElementsHidden for VoiceOver, importantForAccessibility for TalkBack).
const readOut = (node: Node | Node[] | null, reader: Reader): string[] => {
    if (node === null) return [];
    if (typeof node === 'string') return [node];
    if (Array.isArray(node)) return node.flatMap(child => readOut(child, reader));
    const { accessibilityElementsHidden, importantForAccessibility, accessibilityLabel } = node.props;
    const skipped = reader === 'ios' ? accessibilityElementsHidden === true : importantForAccessibility === 'no-hide-descendants';
    if (skipped) return [];
    return [...(accessibilityLabel ? [String(accessibilityLabel)] : []), ...readOut(node.children, reader)];
};

const open = () => {
    let tree: renderer.ReactTestRenderer;
    act(() => {
        tree = renderer.create(<ArkSeedPhraseScreen />);
    });
    return tree!;
};

const pressReveal = (tree: renderer.ReactTestRenderer) => {
    const button = tree.root
        .findAllByType(TouchableOpacity)
        .find(b => drawnText(b).includes(loc.cypherbox.account.ark_seed.reveal) && !drawnText(b).includes(loc.cypherbox.account.ark_seed.reveal_seed_first_btn));
    if (!button) throw new Error('no Reveal button');
    act(() => button.props.onPress());
};

const drawnText = (node: renderer.ReactTestInstance): string =>
    node.children.map(child => (typeof child === 'string' ? child : drawnText(child))).join('');

beforeEach(() => {
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
});

describe('Bark Vault seed screen, before Reveal', () => {
    it('draws none of the words', () => {
        expect(wordsIn(drawn(open()))).toEqual([]);
    });

    it('keeps the grid filled with twelve numbered placeholders', () => {
        const tree = open();
        const placeholders = readAll(tree).filter(text => PLACEHOLDER.test(text));
        expect(placeholders).toHaveLength(WORDS.length);
        expect(placeholders[0].startsWith('1. ')).toBe(true);
        expect(placeholders[11].startsWith('12. ')).toBe(true);
    });

    it.each<Reader>(['ios', 'android'])('reads neither words nor placeholders to a screen reader (%s)', reader => {
        const read = readOut(open().toJSON(), reader).join('\n');
        expect(wordsIn(read)).toEqual([]);
        expect(read.includes('•')).toBe(false);
    });

    it.each<Reader>(['ios', 'android'])('leaves the cover and its Reveal button to a screen reader (%s)', reader => {
        const read = readOut(open().toJSON(), reader);
        expect(read).toContain(loc.cypherbox.account.ark_seed.tap_to_reveal);
        expect(read).toContain(loc.cypherbox.account.ark_seed.reveal);
    });

    it('still draws none of the words while the reveal is in progress', () => {
        const tree = open();
        pressReveal(tree);
        act(() => {
            jest.advanceTimersByTime(700);
        });
        expect(wordsIn(drawn(tree))).toEqual([]);
    });
});

describe('Bark Vault seed screen, after Reveal', () => {
    const revealed = () => {
        const tree = open();
        pressReveal(tree);
        act(() => {
            jest.advanceTimersByTime(800);
        });
        return tree;
    };

    it.each<Reader>(['ios', 'android'])('reads the twelve words out in order (%s)', reader => {
        const read = readOut(revealed().toJSON(), reader);
        const words = read.filter(text => /^\d+\. [a-z]+$/.test(text));
        expect(words).toEqual(WORDS.map((word, i) => `${i + 1}. ${word}`));
    });

    it('leaves no placeholder behind', () => {
        expect(drawn(revealed()).includes('•')).toBe(false);
    });
});

// every string drawn, hidden from a screen reader or not
function readAll(tree: renderer.ReactTestRenderer): string[] {
    const walk = (node: Node | Node[] | null): string[] => {
        if (node === null) return [];
        if (typeof node === 'string') return [node];
        if (Array.isArray(node)) return node.flatMap(walk);
        return walk(node.children);
    };
    return walk(tree.toJSON());
}
