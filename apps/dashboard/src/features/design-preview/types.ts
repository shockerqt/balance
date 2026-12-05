import type { DesignAction, DesignState } from './state/mock-store.ts';

export type DesignStyle = 'balance' | 'prototipo';

export type DesignDispatch = (action: DesignAction, onAccepted?: () => void) => boolean | void;

export interface ViewProps {
  state: DesignState;
  dispatch: DesignDispatch;
  writeBlocked?: boolean;
}
