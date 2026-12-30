/**
 * The decoy storage note tells the user what a decoy password does not mask.
 * There is one Bark Vault per phone, kept outside the storage that a password
 * opens, so the note has to name it, in both languages and in both variants
 * of the note (with and without the Strike rail).
 */

export {};

// eslint-disable-next-line @typescript-eslint/no-var-requires
const en = require('../../loc/en.json');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ar = require('../../loc/ar.json');

describe('decoy storage note', () => {
    const variants = ['help2', 'help2_no_strike'];

    it.each(variants)('%s names the Bark Vault in English', key => {
        expect(en.plausibledeniability[key]).toContain('Your Bark Vault stays visible in both interfaces.');
    });

    it.each(variants)('%s names the Bark Vault in Arabic', key => {
        expect(ar.plausibledeniability[key]).toContain('ستبقى خزنة Bark ظاهرة في الواجهتين.');
    });

    it.each(variants)('%s names it right after the sentence that limits the decoy to the two vaults', key => {
        expect(en.plausibledeniability[key]).toContain(
            'Note: this only masks your Hot and Cold Vaults. Your Bark Vault stays visible in both interfaces.',
        );
        expect(ar.plausibledeniability[key]).toContain(
            'ملاحظة: هذا يخفي الخزنة الساخنة والخزنة الباردة فقط. ستبقى خزنة Bark ظاهرة في الواجهتين.',
        );
    });
});
