Pod::Spec.new do |s|
  s.name = 'MusterHandoff'
  s.version = '1.0.0'
  s.summary = 'System shares and on-device task alerts for Muster.'
  s.homepage = 'https://github.com/zhanghexie/muster-console'
  s.author = 'Muster'
  s.license = { :file => '../../../../../LICENSE' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.source = { :git => 'https://github.com/zhanghexie/muster-console.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'UserNotifications'
  s.source_files = '*.swift'
end
