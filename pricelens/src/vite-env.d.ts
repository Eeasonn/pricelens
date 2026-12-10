/// <reference types="vite/client" />

/** SHA256 of actual data inputs, supplied by Vite for builds and tests. */
declare const __PRICE_WEEKLY_DATA_VERSION__: string;

/** Build-time surface selection for unified vs split internal deployment bundles. */
declare const __APP_SURFACE__: 'full' | 'dashboard' | 'datatool';
