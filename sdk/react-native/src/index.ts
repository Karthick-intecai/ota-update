import pkg from '../package.json' with { type: 'json' };

/** Version of the @ota/react-native package. The native engine binding arrives in Phase 1. */
export const SDK_VERSION: string = pkg.version;
