Pod::Spec.new do |s|
  s.name = 'RumaziBrowserTools'
  s.version = '1.0.0'
  s.summary = 'User-requested browser excerpts'
  s.author = 'Rumazi'
  s.homepage = 'https://rumazi.com'
  s.platforms = { :ios => '15.1' }
  s.source = { :path => '.' }
  s.static_framework = true
  s.swift_version = '5.9'
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'WebKit'
  s.source_files = '*.swift'
end
