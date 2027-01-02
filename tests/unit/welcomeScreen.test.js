import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

const mockDispatch = jest.fn();
jest.mock('@react-navigation/native', () => {
  const actual = jest.requireActual('@react-navigation/native');
  return { ...actual, useNavigation: () => ({ dispatch: mockDispatch }) };
});
jest.mock('../../blue_modules/storage-context', () => {
  const R = require('react');
  return { BlueStorageContext: R.createContext({}) };
});
// Artwork and text only: the tests are about what Start does
jest.mock('../../src/screens/WelcomeScreen/Description', () => () => null);
jest.mock('../../src/component-library', () => {
  const R = require('react');
  const { View } = require('react-native');
  return { ScreenLayout: ({ children }) => R.createElement(View, null, children) };
});
jest.mock('../../src/components/WelcomeWords', () => ({
  GoodLuckWords: () => null,
  StartWord: () => null,
  welcomeArtFits: () => true,
}));
jest.mock('../../src/assets/images', () => ({ Start: 1, Title: 1 }));
jest.mock('../../img', () => ({ MiddleImage: 1, TitleImage: 1 }));

const { BlueStorageContext } = require('../../blue_modules/storage-context');
const WelcomeScreen = require('../../src/screens/WelcomeScreen').default;

const renderWith = async (startAndDecrypt, setWalletsInitialized) => {
  let r;
  await act(async () => {
    r = TestRenderer.create(
      <BlueStorageContext.Provider value={{ setWalletsInitialized, startAndDecrypt }}>
        <WelcomeScreen />
      </BlueStorageContext.Provider>,
    );
  });
  return r;
};

const tapStart = async r => {
  const start = r.root.findAll(n => typeof n.props.onPress === 'function')[0];
  await act(async () => {
    start.props.onPress();
  });
  await act(async () => {});
};

beforeEach(() => mockDispatch.mockClear());

it('Start opens the wallets once the storage opens', async () => {
  const setWalletsInitialized = jest.fn();
  const startAndDecrypt = jest.fn().mockResolvedValue(true);
  const r = await renderWith(startAndDecrypt, setWalletsInitialized);

  await tapStart(r);

  expect(startAndDecrypt).toHaveBeenCalledTimes(1);
  expect(setWalletsInitialized).toHaveBeenCalledWith(true);
  expect(mockDispatch).toHaveBeenCalledTimes(1);
  const action = mockDispatch.mock.calls[0][0];
  expect(action.type).toBe('REPLACE');
  expect(['Navigation', 'DrawerRoot']).toContain(action.payload.name);
});

it('Start stays on the screen while the storage is still closed, and asks again on the next tap', async () => {
  const setWalletsInitialized = jest.fn();
  const startAndDecrypt = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const r = await renderWith(startAndDecrypt, setWalletsInitialized);

  await tapStart(r);

  expect(startAndDecrypt).toHaveBeenCalledTimes(1);
  expect(setWalletsInitialized).not.toHaveBeenCalled();
  expect(mockDispatch).not.toHaveBeenCalled();

  await tapStart(r);

  expect(startAndDecrypt).toHaveBeenCalledTimes(2);
  expect(setWalletsInitialized).toHaveBeenCalledWith(true);
  expect(mockDispatch).toHaveBeenCalledTimes(1);
});
