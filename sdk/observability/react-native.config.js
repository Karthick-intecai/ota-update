// The React Native package class lives in dev.ota.observability.reactnative, not the Android
// namespace autolinking would guess from.
module.exports = {
  dependency: {
    platforms: {
      android: {
        packageImportPath: 'import dev.ota.observability.reactnative.ObservabilityPackage;',
        packageInstance: 'new ObservabilityPackage()',
      },
    },
  },
};
