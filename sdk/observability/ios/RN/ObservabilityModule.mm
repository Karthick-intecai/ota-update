// The interface stays in this file: a public header would pull C++ codegen headers into the pod's
// Swift module, which Swift can't import.
#import <OtaObservabilitySpec/OtaObservabilitySpec.h>

#if __has_include(<OtaObservability/OtaObservability-Swift.h>)
#import <OtaObservability/OtaObservability-Swift.h>
#else
#import "OtaObservability-Swift.h"
#endif

@interface ObservabilityModule : NSObject <NativeObservabilitySpec>
@end

@implementation ObservabilityModule

// Crash reporting starts when the binary loads, before React Native (or the app) runs.
+ (void)load
{
  [ObservabilityBridge start];
}

+ (NSString *)moduleName
{
  return @"OtaObservability";
}

- (void)captureEvent:(NSString *)json
{
  [ObservabilityBridge captureEvent:json];
}

- (void)setIdentity:(NSString *)json
{
  [ObservabilityBridge setIdentity:json];
}

- (void)addBreadcrumb:(NSString *)json
{
  [ObservabilityBridge addBreadcrumb:json];
}

- (NSNumber *)writeFatalSync:(NSString *)json
{
  return @([ObservabilityBridge writeFatalSync:json]);
}

- (void)flush:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  [ObservabilityBridge flush:^{
    resolve(nil);
  }];
}

- (NSString *)testAction
{
  return [ObservabilityBridge testAction];
}

- (void)crashForTest
{
  [ObservabilityBridge crashForTest];
}

- (void)freezeForTest:(double)ms
{
  [ObservabilityBridge freezeForTest:ms];
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeObservabilitySpecJSI>(params);
}

@end
