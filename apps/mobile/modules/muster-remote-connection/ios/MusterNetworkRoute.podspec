Pod::Spec.new do |s|
  s.name = 'MusterNetworkRoute'
  s.version = '1.0.0'
  s.summary = 'Observe iOS network route changes for Muster mobile connections.'
  s.homepage = 'https://github.com/zhanghexie/muster-console'
  s.author = 'Muster'
  s.license = { :file => '../../../../../LICENSE' }
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.source = { :git => 'https://github.com/zhanghexie/muster-console.git' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Network'
  s.source_files = '*.swift'
end
