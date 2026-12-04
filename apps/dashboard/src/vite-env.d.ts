/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** `design` renders the BAL-111 design preview instead of the terminal app. */
  readonly VITE_DASHBOARD_UI?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
