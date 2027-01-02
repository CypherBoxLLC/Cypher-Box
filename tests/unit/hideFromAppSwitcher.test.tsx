// Seed screens where screenshots stay allowed hide only the app-switcher preview: on iOS the snapshot cover goes on
// whatever the privacy setting says, on Android nothing changes (FLAG_SECURE would block screenshots).
import React from 'react';
import renderer, { act } from 'react-test-renderer';

import Privacy from '../../blue_modules/Privacy';
import useHideFromAppSwitcher from '../../src/custom-hooks/useHideFromAppSwitcher';

jest.mock('../../blue_modules/storage-context', () => {
    const { createContext } = require('react');
    return { BlueStorageContext: createContext({ isPrivacyBlurEnabled: false }) };
});

const mockSnapshotEnabled = jest.fn();
jest.mock('react-native-privacy-snapshot', () => ({ enabled: (on: boolean) => mockSnapshotEnabled(on) }));

const mockObscure = { activateObscure: jest.fn(), deactivateObscure: jest.fn() };
jest.mock('react-native-obscure', () => ({
    activateObscure: () => mockObscure.activateObscure(),
    deactivateObscure: () => mockObscure.deactivateObscure(),
}));

// each platform module gets a fresh privacySetting (and so a fresh secret-screen count)
const loadPrivacy = (platform: 'ios' | 'android') => {
    let privacy: any;
    jest.isolateModules(() => {
        privacy = require(`../../blue_modules/Privacy.${platform}`).default;
    });
    return privacy;
};

beforeEach(() => {
    mockSnapshotEnabled.mockClear();
    mockObscure.activateObscure.mockClear();
    mockObscure.deactivateObscure.mockClear();
});

describe('hideFromAppSwitcher on iOS', () => {
    it('covers the app-switcher preview with the privacy setting off, and uncovers it on release', () => {
        const Privacy = loadPrivacy('ios');
        Privacy.hideFromAppSwitcher();
        expect(mockSnapshotEnabled).toHaveBeenLastCalledWith(true);
        Privacy.releaseFromAppSwitcher();
        expect(mockSnapshotEnabled).toHaveBeenLastCalledWith(false);
    });

    it('shares the count with protectSecret, so closing one screen keeps the other covered', () => {
        const Privacy = loadPrivacy('ios');
        Privacy.protectSecret();
        Privacy.hideFromAppSwitcher();
        Privacy.releaseFromAppSwitcher();
        expect(mockSnapshotEnabled).not.toHaveBeenCalledWith(false);
        Privacy.releaseSecret();
        expect(mockSnapshotEnabled).toHaveBeenLastCalledWith(false);
    });
});

describe('hideFromAppSwitcher on Android', () => {
    it('never sets FLAG_SECURE, so screenshots keep working', () => {
        const Privacy = loadPrivacy('android');
        Privacy.hideFromAppSwitcher();
        Privacy.releaseFromAppSwitcher();
        expect(mockObscure.activateObscure).not.toHaveBeenCalled();
        expect(mockObscure.deactivateObscure).not.toHaveBeenCalled();
    });

    it('leaves a protected secret screen protected', () => {
        const Privacy = loadPrivacy('android');
        Privacy.protectSecret();
        Privacy.hideFromAppSwitcher();
        Privacy.releaseFromAppSwitcher();
        expect(mockObscure.activateObscure).toHaveBeenCalledTimes(1);
        expect(mockObscure.deactivateObscure).not.toHaveBeenCalled();
        Privacy.releaseSecret();
        expect(mockObscure.deactivateObscure).toHaveBeenCalledTimes(1);
    });
});

describe('useHideFromAppSwitcher', () => {
    const Screen = ({ active }: { active?: boolean }) => {
        useHideFromAppSwitcher(active);
        return null;
    };

    it('hides while active and releases when it turns inactive or the screen closes', () => {
        const hide = jest.spyOn(Privacy, 'hideFromAppSwitcher').mockImplementation(() => {});
        const release = jest.spyOn(Privacy, 'releaseFromAppSwitcher').mockImplementation(() => {});
        let tree: renderer.ReactTestRenderer;
        act(() => {
            tree = renderer.create(<Screen active={false} />);
        });
        expect(hide).not.toHaveBeenCalled();
        act(() => tree.update(<Screen active />));
        expect(hide).toHaveBeenCalledTimes(1);
        act(() => tree.update(<Screen active={false} />));
        expect(release).toHaveBeenCalledTimes(1);
        act(() => tree.update(<Screen />));
        expect(hide).toHaveBeenCalledTimes(2);
        act(() => tree.unmount());
        expect(release).toHaveBeenCalledTimes(2);
    });
});
