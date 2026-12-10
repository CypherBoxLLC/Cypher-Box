/**
 * Side padding on the Bark screens' scroll containers.
 *
 * Two of them put `paddingHorizontal` on the ScrollView itself. In a right-to-left layout that
 * pushed the whole screen sideways by the padding: on the send screen the destination field ran off
 * the edge in Arabic, and on the transaction details screen the amount sat off-centre. The padding
 * belongs on the scrolled content (`contentContainerStyle`), which lays out the same in both
 * directions. The screens pull the native bark binding, so these read their source.
 */
import fs from 'fs';
import path from 'path';

const read = (file: string) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8');
const block = (source: string, name: string) => {
    const start = source.indexOf(`    ${name}: {`);
    return start < 0 ? '' : source.slice(start, source.indexOf('    },', start));
};

describe.each(['ArkSendScreen', 'ArkTransactionDetailsScreen'])('%s', screen => {
    const styles = read(`src/screens/Ark/${screen}/styles.ts`);
    const source = read(`src/screens/Ark/${screen}/index.tsx`);

    it('keeps the ScrollView itself free of side padding', () => {
        expect(block(styles, 'main')).toMatch(/flex: 1/);
        expect(block(styles, 'main')).not.toMatch(/padding/);
    });

    it('pads the scrolled content instead', () => {
        expect(block(styles, 'content')).toMatch(/paddingHorizontal: \d+/);
        expect(source).toMatch(/style=\{styles\.main\}\s*contentContainerStyle=\{styles\.content\}/);
    });
});
