import { useEffect } from 'react';

import Privacy from '../../blue_modules/Privacy';

/**
 * Hides a screen that shows or takes a recovery phrase from the app-switcher preview, whatever the privacy setting
 * says, while leaving screenshots allowed on every platform. On iOS the preview is covered when the app leaves the
 * foreground; Android has no way to do that without blocking screenshots, so there it does nothing. Released when the
 * screen closes or `active` turns false. Use `useProtectSecret` instead where screenshots must be blocked too.
 */
export default function useHideFromAppSwitcher(active = true) {
    useEffect(() => {
        if (!active) return;
        Privacy.hideFromAppSwitcher();
        return () => Privacy.releaseFromAppSwitcher();
    }, [active]);
}
