import type { Dispatch } from 'react';
import type { DesignAction, DesignState } from './state/mock-store.ts';

export type DesignStyle = 'balance' | 'prototipo';

export interface ViewProps {
  state: DesignState;
  dispatch: Dispatch<DesignAction>;
}
