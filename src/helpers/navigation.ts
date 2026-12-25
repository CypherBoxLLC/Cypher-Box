import * as NavigationService from '../../NavigationService';
import { CommonActions, StackActions } from '@react-navigation/native';

// Screens that have been relocated into a nested navigator but whose
// call sites we don't want to touch. When an external caller does
// `dispatchNavigate('SavingVaultIntro')`, React Navigation can't find
// that route at the top level anymore (the nested navigator isn't
// mounted yet), so we translate it here:
//   dispatchNavigate('SavingVaultIntro')
//     → navigate('HotVaultFlow', { screen: 'SavingVaultIntro', params: ... })
//
// Why a lookup table rather than per-call updates:
//   - 5+ call sites across HomeScreen, BottomBar, ColdVaultIntro, etc.
//   - Mixing direct + nested forms in the codebase is a recipe for
//     future bugs where someone adds a 6th call site forgetting the
//     nesting. Centralizing means "dispatchNavigate by name" always
//     just works.
//   - See Navigation.js → HotVaultFlow for why these screens are nested
//     (Fabric slowness in @react-navigation/stack's card wrapper).
const NESTED_ROUTE_PARENT: Record<string, string> = {
  SavingVaultIntro: 'HotVaultFlow',
  SavingVault: 'HotVaultFlow',
  SavingVaultCreated: 'HotVaultFlow',
  // The last step of Hot Vault creation, since USDT comes with the vault.
  UsdtSwapsCreated: 'HotVaultFlow',
};

export default function dispatchNavigate(routeName: string, params?: any) {
  const parent = NESTED_ROUTE_PARENT[routeName];
  if (parent) {
    NavigationService.dispatch(
      CommonActions.navigate({
        name: parent,
        params: {
          screen: routeName,
          params: params,
        },
      }),
    );
    return;
  }
  NavigationService.dispatch(
    CommonActions.navigate({
      name: routeName,
      params: params
    }),
  );
};

export function dispatchReset(routeName: string, params?: any) {
  NavigationService.dispatch(
    CommonActions.reset({
      index: 0,
      routes: [{ name: routeName, params }],
    })
  );
};

/**
 * Back to the first screen of the current stack, keeping it as it is: what
 * the user typed there survives. A stack with nothing under the current
 * screen is reset to the fallback instead, so this never strands anyone.
 */
export function dispatchPopToTop(fallbackRouteName: string) {
  const ref = NavigationService.navigationRef;
  // The focused stack is the innermost one: the root holds a single route
  // with the app's navigator nested under it, so only the deepest state says
  // whether there is anything to pop back to.
  let state: { index?: number; routes: Array<{ state?: any }> } | undefined = ref.isReady()
    ? ref.getRootState()
    : undefined;
  while (state) {
    const nested = state.routes[state.index ?? 0]?.state;
    if (!nested || !Array.isArray(nested.routes)) break;
    state = nested;
  }
  if (state && state.routes.length > 1) {
    NavigationService.dispatch(StackActions.popToTop());
    return;
  }
  dispatchReset(fallbackRouteName);
}

export const resetAndNavigate = (parentRouteName: string, nextRouteName: string, params?: any) => {
  NavigationService.dispatch(CommonActions.reset({
    index: 1,
    routes: [
      { name: parentRouteName },
      { name: nextRouteName, params },
    ],
  }));
};
