// The interface stays in this file: a public header would pull C++ codegen headers into the pod's
// Swift module (OtaBridge.swift), which Swift can't import.
#import <OtaSpec/OtaSpec.h>

#if __has_include(<OtaReactNative/OtaReactNative-Swift.h>)
#import <OtaReactNative/OtaReactNative-Swift.h>
#else
#import "OtaReactNative-Swift.h"
#endif

@interface OtaModule : NSObject <NativeOtaSpec>
@end

@implementation OtaModule

+ (NSString *)moduleName
{
  return @"OtaModule";
}

- (void)markHealthy
{
  [OtaBridge markHealthy];
}

- (NSNumber *)recordLaunchFailure
{
  return @([OtaBridge recordLaunchFailure]);
}

- (NSDictionary *)getCurrentUpdate
{
  NSString *updateId = [OtaBridge currentUpdateId];
  return @{@"id" : updateId ?: (id)[NSNull null], @"isEmbedded" : @(updateId == nil)};
}

- (void)checkForUpdate:(RCTPromiseResolveBlock)resolve reject:(RCTPromiseRejectBlock)reject
{
  [OtaBridge checkForUpdate:^(NSString *result) {
    resolve(result);
  }];
}

- (void)bundleStarted
{
  [OtaBridge bundleStarted];
}

- (void)log:(NSString *)message
{
  [OtaBridge log:message];
}

- (std::shared_ptr<facebook::react::TurboModule>)getTurboModule:
    (const facebook::react::ObjCTurboModule::InitParams &)params
{
  return std::make_shared<facebook::react::NativeOtaSpecJSI>(params);
}

@end
