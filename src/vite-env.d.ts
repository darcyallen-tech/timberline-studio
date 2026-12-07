/// <reference types="vite/client" />

import type { RockStudioApi, TreeApi } from './types/api';

declare global {
  const __APP_VERSION__: string;
  const __BUILD_TIME__: string;
  const __EXE_NAME__: string;
  const __EXPORTER_CURRENT__: Record<string, string>;

  interface Window {
    rockStudio: RockStudioApi & TreeApi;
  }
}

export {};
