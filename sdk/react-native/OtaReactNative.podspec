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
  s.dependency "OTASDK"

  install_modules_dependencies(s)
end
