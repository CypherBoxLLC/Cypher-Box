/**
 * The in-app Terms of Service and Privacy Policy, in both build flavors.
 *
 * A build made with the Strike rail shows the full text. A build made
 * without it (services/buildFlavor) leaves out every passage that describes
 * Strike: its entry in the list of custodians, the Crypto Exchanges section
 * about buying and selling, the sign-in server paragraph and Strike's entry
 * under third-party data. Nothing else changes, and the sections after the
 * one left out move up so the numbering has no gap. Both languages.
 */

import React from 'react';
import { Text as RNText } from 'react-native';
import renderer, { act } from 'react-test-renderer';
import TermsOfService from '../../src/screens/TermOfService';
import TermsArabic from '../../src/screens/TermOfService/TermsArabic';

jest.setTimeout(30 * 1000);

// Stands in for services/buildFlavor: whether this build was made with the Strike rail.
const mockBuild = { strikeInBuild: true };
jest.mock('@Cypher/services/buildFlavor', () => ({
    isStrikeInBuild: () => mockBuild.strikeInBuild,
    strikeCopy: (withStrike: unknown, withoutStrike: unknown) => (mockBuild.strikeInBuild ? withStrike : withoutStrike),
}));
jest.mock('@Cypher/component-library', () => {
    const { createElement, Fragment } = require('react');
    const { Text } = require('react-native');
    return { ScreenLayout: ({ children }: any) => createElement(Fragment, null, children), Text };
});
jest.mock('@Cypher/components', () => {
    const { Text } = require('react-native');
    return { GradientText: Text };
});
jest.mock('@Cypher/style-guide', () => ({ colors: { white: '#fff', pink: { default: '#f0f' }, gray: {} } }));

/** A Text node's own words, with nested values (section numbers, flavor wording) joined in. */
const flatten = (children: unknown): string =>
    ([] as unknown[]).concat(children).map(c => (typeof c === 'string' || typeof c === 'number' ? String(c) : '')).join('');

async function read(element: React.ReactElement): Promise<string[]> {
    let tree: renderer.ReactTestRenderer | undefined;
    await act(async () => {
        tree = renderer.create(element);
    });
    const lines = (tree as renderer.ReactTestRenderer).root
        .findAllByType(RNText)
        .map(node => flatten(node.props.children).replace(/\s+/g, ' ').trim())
        .filter(Boolean);
    (tree as renderer.ReactTestRenderer).unmount();
    return lines;
}

const english = () => read(<TermsOfService />);
const arabic = () => read(<TermsArabic styles={{}} aspTermsUrl="https://second.tech/terms" onAspTermsPress={() => {}} />);

/** The numbers of the Terms of Service headings, up to where the Privacy Policy restarts at 1. */
function termsHeadingNumbers(lines: string[]): number[] {
    const numbers = lines.map(line => /^(\d+)\. /.exec(line)).filter(Boolean).map(m => Number((m as RegExpExecArray)[1]));
    const restart = numbers.indexOf(1, 1);
    return restart === -1 ? numbers : numbers.slice(0, restart);
}

afterEach(() => {
    mockBuild.strikeInBuild = true;
});

describe('the Terms in a build with the Strike rail', () => {
    it('are the full text, in English', async () => {
        const lines = await english();
        const text = lines.join('\n');
        expect(text).toContain('• Strike: A regulated cryptocurrency exchange');
        expect(text).toContain('2. Crypto Exchanges');
        expect(text).toContain('buy or sell bitcoin');
        expect(text).toContain('including but not limited to CoinOS, Strike, the Ark Service Provider');
        expect(text).toContain('Authentication tokens for CoinOS and Strike: stored');
        expect(text).toContain('If you choose to log in to Strike');
        expect(text).toContain('you create under Section 5.');
        expect(text).toContain('removes its addresses. Data sent to our OAuth server is not kept beyond the active session.');
        expect(termsHeadingNumbers(lines)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    });

    it('are the full text, in Arabic', async () => {
        const lines = await arabic();
        const text = lines.join('\n');
        expect(text).toContain('• Strike:');
        expect(text).toContain('2. منصات تداول العملات المشفّرة');
        expect(text).toContain('CoinOS وStrike ومزوّد خدمة Ark');
        expect(text).toContain('بـ CoinOS وStrike:');
        expect(text).toContain('بموجب البند 5.');
        expect(termsHeadingNumbers(lines)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
    });
});

describe('the Terms in a build without the Strike rail', () => {
    beforeEach(() => {
        mockBuild.strikeInBuild = false;
    });

    it('do not name Strike or describe buying and selling, in English', async () => {
        const lines = await english();
        const text = lines.join('\n');
        expect(text).not.toMatch(/strike/i);
        expect(text).not.toContain('Crypto Exchanges');
        expect(text).not.toMatch(/buy or sell/i);
        expect(text).not.toMatch(/OAuth/);
        // what stays, reworded only by the missing name
        expect(text).toContain('• CoinOS: A Lightning Network service provider');
        expect(text).toContain('including but not limited to CoinOS, the Ark Service Provider');
        expect(text).toContain('Authentication tokens for CoinOS: stored');
        expect(text).toContain('CoinOS (when you create or log in to a CoinOS Lightning Account):');
    });

    it('number the sections 1 to 17 with no gap, and point at the Bark Vault section by its new number', async () => {
        const lines = await english();
        expect(termsHeadingNumbers(lines)).toEqual(Array.from({ length: 17 }, (_, i) => i + 1));
        const text = lines.join('\n');
        expect(text).toContain('2. Self-Custodial Vault(s)');
        expect(text).toContain('4. Non-Custodial Lightning Vault (Bark Vault)');
        expect(text).toContain('you create under Section 4.');
        expect(text).toContain('described in Section 1,');
        expect(text).toContain('17. Miscellaneous');
    });

    it('do the same in Arabic', async () => {
        const lines = await arabic();
        const text = lines.join('\n');
        expect(text).not.toMatch(/strike/i);
        expect(text).not.toContain('منصات تداول العملات المشفّرة');
        expect(text).not.toMatch(/OAuth/);
        expect(text).toContain('• CoinOS:');
        expect(text).toContain('CoinOS ومزوّد خدمة Ark');
        expect(text).toContain('بـ CoinOS: ');
        expect(text).toContain('بموجب البند 4.');
        expect(termsHeadingNumbers(lines)).toEqual(Array.from({ length: 17 }, (_, i) => i + 1));
    });
});
