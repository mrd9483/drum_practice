/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Neon Auth base URL; cloud sync is off when unset. */
  readonly VITE_NEON_AUTH_URL?: string;
  /** Base URL of the API Function (ends with "/"); cloud sync is off when unset. */
  readonly VITE_API_URL?: string;
}
