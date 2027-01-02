// The interface stays in this file: a public header would pull C++ codegen headers into the pod's
// Swift module, which Swift can't import.
#import <OtaObservabilitySpec/OtaObservabilitySpec.h>

#if __has_include(<OtaObservability/OtaObservability-Swift.h>)
#import <OtaObservability/OtaObservability-Swift.h>
#elif __has_include("OtaObservability-Swift.h")
#import "OtaObservability-Swift.h"
#else
// Swift Package Manager builds the Swift bridge as its own target (see Package.swift), whose generated
// header isn't visible here. ObservabilityBridge is exported to Objective-C under this fixed name, so
// declaring its interface is enough; test/pack.test.ts keeps this list in step with the Swift file.
@interface ObservabilityBridge : NSObject
+ (void)start;
+ (void)captureEvent:(NSString *_Nonnull)json;
+ (void)setIdentity:(NSString *_Nonnull)json;
+ (void)addBreadcrumb:(NSString *_Nonnull)json;
+ (BOOL)writeFatalSync:(NSString *_Nonnull)json;
+ (nullable NSString *)testAction;
+ (void)crashForTest;
+ (void)freezeForTest:(double)ms;
+ (void)flush:(void (^_Nonnull)(void))completion;
@end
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
