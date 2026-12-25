/**
 * Scanning a signed transaction back from a COLDCARD Q. Over 920 bytes (about six capsules) it comes as an animated
 * BBQr of type T, the raw bytes of the finished transaction. The scanner read those as text, which destroyed the
 * transaction, so the payment could only come back on a microSD card.
 *
 * The scanner screen is drawn here and shown the frames the bbqr package makes, one by one, as the camera does.
 */

import React from 'react';
import renderer, { act } from 'react-test-renderer';
import * as bitcoin from 'bitcoinjs-lib';

import ScanQRCode from '../../screen/send/ScanQRCode';
import { assertSignedTxMatchesPsbt, isRawTransactionHex, parseImportedTransaction } from '../../src/helpers/signedTransaction';

// The package is ESM only, which Jest doesn't load: its browser build is the same code.
jest.mock(
    'bbqr',
    () => {
        const code = require('fs').readFileSync(require('path').resolve(__dirname, '../../node_modules/bbqr/dist/bbqr.iife.js'), 'utf8');
        // eslint-disable-next-line no-new-func
        return new Function(`${code}\nreturn BBQr;`)();
    },
    { virtual: true },
);
const { splitQRs } = require('bbqr');

const mockCamera: { onReadCode?: (event: any) => void } = {};
jest.mock('react-native-camera-kit', () => ({
    Camera: (props: any) => {
        mockCamera.onReadCode = props.onReadCode;
        return null;
    },
    CameraType: { Back: 'back', Front: 'front' },
}));
const mockNavigate = jest.fn();
const mockRoute: { params: any } = { params: {} };
jest.mock('@react-navigation/native', () => ({
    useNavigation: () => ({ navigate: mockNavigate, goBack: jest.fn() }),
    useRoute: () => mockRoute,
    useIsFocused: () => true,
}));
jest.mock('react-native-elements', () => ({ Icon: () => null }));
jest.mock('react-native-image-picker', () => ({ launchImageLibrary: jest.fn() }));
jest.mock('@flyskywhy/react-native-qrcode-local-image', () => ({ decode: jest.fn() }), { virtual: true });
jest.mock('../../BlueComponents', () => ({ BlueLoading: () => null, BlueText: () => null, BlueSpacing40: () => null }));
jest.mock('../../components/Alert', () => jest.fn());
jest.mock('../../components/Button', () => () => null);
jest.mock('../../components/themes', () => ({ useTheme: () => ({ colors: {} }) }));
jest.mock('../../class/camera', () => ({ openPrivacyDesktopSettings: jest.fn() }));
jest.mock('../../helpers/scan-qr', () => ({ isCameraAuthorizationStatusGranted: () => Promise.resolve(true) }));
jest.mock('../../blue_modules/fs', () => ({ showFilePickerAndReadFile: jest.fn() }));

const OWN = bitcoin.payments.p2wpkh({ hash: Buffer.alloc(20, 1) });
const PAYEE = bitcoin.payments.p2wpkh({ hash: Buffer.alloc(20, 2) });
const CAPSULES = 8;
const SEQUENCE = 0xfffffffd;

// hashes, so they don't compress, as real signatures and keys don't
const bytes = (length: number, seed: number) =>
    Buffer.concat([0, 1, 2].map(i => bitcoin.crypto.sha256(Buffer.from([seed, i])))).slice(0, length);

const reviewed = new bitcoin.Psbt();
const signed = new bitcoin.Transaction();
signed.version = 2;
for (let i = 0; i < CAPSULES; i++) {
    reviewed.addInput({ hash: bytes(32, i), index: i, sequence: SEQUENCE, witnessUtxo: { script: OWN.output as Buffer, value: 50_000 } });
    signed.addInput(bytes(32, i), i, SEQUENCE);
    signed.setWitness(i, [bytes(71, i + 20), bytes(33, i + 40)]);
}
for (const [script, value] of [
    [PAYEE.output, 300_000],
    [OWN.output, 95_000],
] as [Buffer, number][]) {
    reviewed.addOutput({ script, value });
    signed.addOutput(script, value);
}

/** Shows the scanner these frames and returns what it hands the screen that opened it. */
const scan = async (frames: string[]): Promise<string[]> => {
    const received: string[] = [];
    mockRoute.params = { launchedBy: 'HardwareWalletTransactionContinue', onBarScanned: (ret: any) => received.push(ret?.data ?? ret) };
    let screen: renderer.ReactTestRenderer;
    await act(async () => {
        screen = renderer.create(<ScanQRCode />);
    });
    for (const frame of frames) {
        await act(async () => mockCamera.onReadCode?.({ nativeEvent: { codeStringValue: frame } }));
    }
    act(() => screen.unmount());
    return received;
};

const frames = (raw: Uint8Array, fileType: string, options: object = {}): string[] =>
    splitQRs(new Uint8Array(raw), fileType, { maxVersion: 12, ...options }).parts;

beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('a finished transaction (type T)', () => {
    const raw = signed.toBuffer();

    // the package falls back from Z (compressed) to 2 (base32) when compressing doesn't help, as COLDCARD Q does
    it.each(['Z', '2', 'H'])('comes back whole, in encoding %s', async encoding => {
        expect(raw.length).toBeGreaterThan(920);
        const parts = frames(raw, 'T', { encoding });
        expect(parts.length).toBeGreaterThan(1);
        expect(parts[0].slice(3, 4)).toBe('T');

        const received = await scan(parts);
        expect(received).toEqual([signed.toHex()]);
        expect(mockNavigate).toHaveBeenCalledWith(expect.objectContaining({ name: 'HardwareWalletTransactionContinue' }));

        // what the signing screens and Import Transaction do with it
        expect(isRawTransactionHex(received[0])).toBe(true);
        expect(assertSignedTxMatchesPsbt(received[0], reviewed).getId()).toBe(signed.getId());
        expect(parseImportedTransaction(received[0])).toEqual({ txhex: signed.toHex() });
    });

    it('comes back whole when the camera joins in the middle and sees frames twice', async () => {
        const parts = frames(raw, 'T');
        const seen = [...parts.slice(1), parts[1], parts[0]];
        expect(await scan(seen)).toEqual([signed.toHex()]);
    });

    it('is still refused when it is not the reviewed one', async () => {
        const other = signed.clone();
        other.outs[0].script = OWN.output as Buffer;
        const [received] = await scan(frames(other.toBuffer(), 'T'));
        expect(received).toBe(other.toHex());
        expect(() => assertSignedTxMatchesPsbt(received, reviewed)).toThrow();
    });
});

describe('the other types read as before', () => {
    it('a PSBT (P) in base64', async () => {
        expect(await scan(frames(reviewed.toBuffer(), 'P'))).toEqual([reviewed.toBase64()]);
    });

    it.each([
        ['J', JSON.stringify({ chain: 'BTC', xfp: '73C5DA0A', note: 'x'.repeat(900) })],
        ['U', 'wpkh([73c5da0a/84h/0h/0h]xpub…/<0;1>/*) محفظة'],
    ])('text (%s) as the text it is', async (fileType, text) => {
        expect(await scan(frames(Buffer.from(text, 'utf8'), fileType))).toEqual([text]);
    });
});
