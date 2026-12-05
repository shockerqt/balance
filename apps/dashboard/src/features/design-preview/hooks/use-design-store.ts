import { useEffect, useReducer, useState } from 'react';
import { localDateId } from '../state/dates.ts';
import { createMockState } from '../state/mock-data.ts';
import {
  APPEARANCE_STORAGE_KEY,
  type Appearance,
  designReducer,
  parseAppearance,
  resolveScheme,
} from '../state/mock-store.ts';

export function readAppearance() {
  try {
    return parseAppearance(window.localStorage.getItem(APPEARANCE_STORAGE_KEY));
  } catch {
    return parseAppearance(null);
  }
}

export function useDesignScheme(appearance: Appearance) {
  const [prefersDark, setPrefersDark] = useState(
    () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false,
  );

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!query) return undefined;
    const listener = (event: MediaQueryListEvent) => setPrefersDark(event.matches);
    query.addEventListener('change', listener);
    return () => query.removeEventListener('change', listener);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(APPEARANCE_STORAGE_KEY, appearance);
    } catch {
      /* Storage may be unavailable (private mode); the choice stays in memory. */
    }
  }, [appearance]);

  return resolveScheme(appearance, prefersDark);
}

/** Mock store plus local-only appearance persistence for the design preview. */
export function useDesignStore() {
  const [state, dispatch] = useReducer(designReducer, undefined, () =>
    createMockState(localDateId(new Date()), readAppearance()),
  );
  const scheme = useDesignScheme(state.appearance);
  return { state, dispatch, scheme };
}
