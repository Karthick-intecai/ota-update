Pod::Spec.new do |s|
  s.name          = "OTASDK"
  s.version       = "0.0.0"
  s.summary       = "OTA update engine for iOS (POC 2)"
  s.homepage      = "https://github.com/Karthick-intecai/ota-update"
  s.license       = "UNLICENSED"
  s.authors       = "OTA"
  s.platforms     = { :ios => "15.1" }
  s.source        = { :git => "https://github.com/Karthick-intecai/ota-update.git" }
  s.source_files  = "Sources/OTASDK/**/*.swift"
  s.swift_version = "5.9"
  # Test-build fault injection: pass OTA_FAULT_INJECTION=1 to `pod install` (see poc/rn-harness).
  if ENV["OTA_FAULT_INJECTION"] == "1"
    s.pod_target_xcconfig = { "SWIFT_ACTIVE_COMPILATION_CONDITIONS" => "$(inherited) OTA_FAULT_INJECTION" }
  end
end
