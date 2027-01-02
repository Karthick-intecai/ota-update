require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "OtaReactNative"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://github.com/Karthick-intecai/ota-update"
  s.license      = "UNLICENSED"
  s.authors      = "OTA"
  s.platforms    = { :ios => "15.1" }
  s.source       = { :git => "https://github.com/Karthick-intecai/ota-update.git" }
  s.source_files = "ios/**/*.{h,m,mm,swift}"
  s.swift_version = "5.9"
  # The OTA engine's sources are copied into ios/Engine (scripts/vendor-engine.mjs) and built into this pod.
  # Test-build fault injection: pass OTA_FAULT_INJECTION=1 to `pod install` (see poc/rn-harness).
  if ENV["OTA_FAULT_INJECTION"] == "1"
    s.pod_target_xcconfig = { "SWIFT_ACTIVE_COMPILATION_CONDITIONS" => "$(inherited) OTA_FAULT_INJECTION" }
  end

  install_modules_dependencies(s)
end
