import { StyleSheet, TextStyle, ViewStyle } from 'react-native';

import { colors } from '@Cypher/style-guide';

interface Style {
    main: ViewStyle;
    content: ViewStyle;
    destLabel: TextStyle;
    destInputWrap: ViewStyle;
    destInput: TextStyle;
    pasteBtn: ViewStyle;
    pasteBtnText: TextStyle;
    scanBtn: ViewStyle;
    scanBtnText: TextStyle;
    kindPill: ViewStyle;
    kindPillText: TextStyle;
    feePreviewBox: ViewStyle;
    feeRow: ViewStyle;
    feeLabel: TextStyle;
    feeValue: TextStyle;
    estimateBtn: ViewStyle;
    estimateBtnText: TextStyle;
    confirmBtn: ViewStyle;
    confirmBtnText: TextStyle;
    error: TextStyle;
    footer: ViewStyle;
}

export default StyleSheet.create<Style>({
    main: {
        flex: 1,
    },
    // The side padding belongs to the scrolled content, not to the ScrollView itself. On the
    // ScrollView it pushed everything 16pt to the right in a right-to-left layout, so the
    // destination field ran off the edge of the screen in Arabic.
    content: {
        paddingHorizontal: 16,
        paddingBottom: 12,
    },
    destLabel: {
        color: colors.white,
        fontSize: 13,
        marginBottom: 6,
        marginLeft: 4,
    },
    destInputWrap: {
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: '#1a1a1a',
        borderRadius: 12,
        borderWidth: 1,
        borderColor: '#333',
        paddingHorizontal: 12,
        // Fixed height so a long pasted invoice/address scrolls INSIDE the
        // field instead of growing the box to a dozen lines (Bam: the field
        // must stay the same size regardless of content length).
        height: 64,
        marginBottom: 8,
    },
    destInput: {
        flex: 1,
        color: colors.white,
        fontSize: 14,
        paddingVertical: 10,
        // Bound the multiline text region and pin it to the top so long
        // content scrolls within the fixed-height wrapper above.
        maxHeight: 44,
        textAlignVertical: 'top',
    },
    pasteBtn: {
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.ark.light,
        marginLeft: 8,
    },
    pasteBtnText: {
        color: colors.ark.light,
        fontSize: 12,
        fontFamily: 'Lato-Bold',
    },
    // Same outline-pill look as PASTE so the two buttons read as a
    // matched pair — Bam wanted SCAN immediately adjacent to PASTE in
    // the destination row, not buried in a different surface.
    scanBtn: {
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.ark.light,
        marginLeft: 6,
    },
    scanBtnText: {
        color: colors.ark.light,
        fontSize: 12,
        fontFamily: 'Lato-Bold',
    },
    kindPill: {
        alignSelf: 'flex-start',
        paddingHorizontal: 10,
        paddingVertical: 3,
        borderRadius: 10,
        borderWidth: 1,
        marginBottom: 16,
        marginLeft: 4,
    },
    kindPillText: {
        fontSize: 11,
        fontFamily: 'Lato-Bold',
    },
    feePreviewBox: {
        backgroundColor: '#111',
        borderRadius: 12,
        borderWidth: 1,
        borderColor: '#2a2a2a',
        paddingVertical: 12,
        paddingHorizontal: 14,
        marginTop: 8,
        marginBottom: 14,
    },
    feeRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        paddingVertical: 4,
    },
    feeLabel: {
        color: colors.gray.light,
        fontSize: 13,
    },
    feeValue: {
        color: colors.white,
        fontSize: 13,
        fontFamily: 'Lato-Bold',
    },
    estimateBtn: {
        backgroundColor: 'transparent',
        borderRadius: 20,
        height: 44,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 1.5,
        borderColor: colors.ark.light,
        marginTop: 6,
    },
    estimateBtnText: {
        color: colors.ark.light,
        fontSize: 14,
        fontFamily: 'Lato-Bold',
    },
    confirmBtn: {
        backgroundColor: colors.ark.light,
        borderRadius: 20,
        height: 50,
        alignItems: 'center',
        justifyContent: 'center',
        marginTop: 10,
    },
    confirmBtnText: {
        color: colors.black.default,
        fontSize: 15,
        fontFamily: 'Lato-Bold',
    },
    error: {
        color: '#FF7A68',
        fontSize: 13,
        marginTop: 8,
        marginHorizontal: 4,
    },
    footer: {
        paddingBottom: 20,
    },
});
