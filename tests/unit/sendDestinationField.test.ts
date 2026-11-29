/**
 * The Strike and CoinOS Send screen's destination field.
 *
 * It used to be a wide gradient field with two large Paste and Scan buttons under it. It now
 * follows the Bark send screen: Paste and Scan are small and sit inside the field, in the Lightning
 * account's pink where Bark's are white. The screen pulls native modules, so these read its source.
 */
import fs from 'fs';
import path from 'path';

import { luminance, readableTextOn } from '../../src/helpers/readableTextOn';

const read = (file: string) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
const loc = (lang: string) => JSON.parse(read(`loc/${lang}.json`));

describe('Send screen destination field', () => {
    const screen = read('src/screens/Send/index.tsx');
    const styles = read('src/screens/Send/styles.ts');

    it('has Paste and Scan inside the field', () => {
        const field = screen.slice(screen.indexOf('styles.destInputWrap'), screen.indexOf('styles.destFull'));
        expect(field).toMatch(/<TextInput/);
        expect(field).toMatch(/styles\.pasteBtn[\s\S]*styles\.scanBtn/);
    });

    it('colours them with the Lightning pink', () => {
        for (const name of ['pasteBtn', 'scanBtn', 'fieldBtnText']) {
            const block = styles.slice(styles.indexOf(`    ${name}: {`));
            expect(block.slice(0, block.indexOf('},'))).toMatch(/colors\.pink\./);
        }
    });

    it('shows what was entered, not a shortened copy that an edit would then save', () => {
        expect(screen).toMatch(/value=\{sender\}/);
        expect(screen).not.toMatch(/shortenAddress/);
    });

    it('labels the field in English and Arabic', () => {
        expect(loc('en').cypherbox.payments.send.destination).toBe('Destination');
        expect(loc('ar').cypherbox.payments.send.destination).toBeTruthy();
    });
});

describe('the keyboard Max key', () => {
    it('gets a wider pill and no letter spacing for the longer Arabic label', () => {
        const keyboard = read('src/components/CustomKeyboard/index.tsx');
        expect(keyboard).toMatch(/I18nManager\.isRTL && styles\.maxButtonWide/);
        expect(keyboard).toMatch(/styles\.maxTextJoined/);
    });
});

describe('the Max label colour', () => {
    // the fills the screens actually pass to the keyboard
    const lightningPink = ['#FF65DD', 'rgba(214, 23, 161, 0.9)'];
    const barkWhite = ['#FFFFFF', '#FFFFFF'];
    const strikeBuyGrey = ['#EBEDF0', '#EBEDF0'];

    it('is white on the pink Lightning pill', () => {
        expect(readableTextOn(lightningPink)).toBe('#FFFFFF');
    });

    it('stays black on the light pills, where white would vanish', () => {
        expect(readableTextOn(barkWhite)).toBe('#000000');
        expect(readableTextOn(strikeBuyGrey)).toBe('#000000');
    });

    it('falls back to black when the colours cannot be read', () => {
        expect(readableTextOn(undefined)).toBe('#000000');
        expect(readableTextOn(['not-a-colour'])).toBe('#000000');
    });

    it('reads hex and rgb colours', () => {
        expect(luminance('#000')).toBe(0);
        expect(luminance('#FFFFFF')).toBeCloseTo(1, 5);
        expect(luminance('rgb(255, 255, 255)')).toBeCloseTo(1, 5);
        expect(luminance('rgba(999, 0, 0, 1)')).toBeNull();
        expect(luminance(42)).toBeNull();
    });

    it('is taken from the fill, not fixed, on the shared keyboard', () => {
        const keyboard = read('src/components/CustomKeyboard/index.tsx');
        expect(keyboard).toMatch(/readableTextOn\(colors_\)/);
    });
});
