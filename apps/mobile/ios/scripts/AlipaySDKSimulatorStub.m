//
//  AlipaySDKSimulatorStub.m
//
//  arm64-apple-ios-simulator 空实现切片，用于与 AlipaySDK.framework 的 fat binary 合并。
//
//  背景：AlipaySDK（15.8.11）只有 armv7/x86_64(模拟器)/arm64(真机) 切片，
//  而 iOS 26+ 模拟器运行时不再提供 x86_64，导致模拟器构建无法链接。
//  工程此前用 EXCLUDED_ARCHS[sdk=iphonesimulator*]=arm64 规避（模拟器只能跑 Rosetta x86_64），
//  在 iOS 27 模拟器（仅 arm64）下彻底不可用。
//
//  本文件编译出的 arm64-simulator 切片与原厂 fat binary 合并后：
//  - 真机构建：链接原厂 arm64 切片，行为不变；
//  - 模拟器构建：链接本 stub，支付/授权接口以错误回调返回，应用可正常运行调试。
//
//  仅声明 RNAlipay 实际用到的方法，保持最小化。
//

#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

typedef void (^CompletionBlock)(NSDictionary *resultDic);

@interface AlipaySDK : NSObject

@property (nonatomic, weak, nullable) UIWindow *targetWindow;

+ (AlipaySDK *)defaultService;

- (void)payOrder:(NSString *)orderStr
      fromScheme:(NSString *)schemeStr
        callback:(nullable CompletionBlock)completionBlock;

- (void)processOrderWithPaymentResult:(NSURL *)resultUrl
                      standbyCallback:(nullable CompletionBlock)completionBlock;

- (void)auth_V2WithInfo:(NSString *)infoStr
             fromScheme:(NSString *)schemeStr
               callback:(nullable CompletionBlock)completionBlock;

- (void)processAuth_V2Result:(NSURL *)resultUrl
             standbyCallback:(nullable CompletionBlock)completionBlock;

- (NSString *)currentVersion;

@end

NS_ASSUME_NONNULL_END

@implementation AlipaySDK

+ (AlipaySDK *)defaultService {
  static AlipaySDK *instance;
  static dispatch_once_t onceToken;
  dispatch_once(&onceToken, ^{
    instance = [AlipaySDK new];
  });
  return instance;
}

static NSDictionary *SimulatorStubResult(void) {
  return @{
    @"resultStatus" : @"4000",
    @"memo" : @"AlipaySDK 模拟器 stub：模拟器不支持支付宝支付/授权",
  };
}

- (void)payOrder:(NSString *)orderStr
      fromScheme:(NSString *)schemeStr
        callback:(nullable CompletionBlock)completionBlock {
  if (completionBlock) {
    completionBlock(SimulatorStubResult());
  }
}

- (void)processOrderWithPaymentResult:(NSURL *)resultUrl
                      standbyCallback:(nullable CompletionBlock)completionBlock {
  if (completionBlock) {
    completionBlock(SimulatorStubResult());
  }
}

- (void)auth_V2WithInfo:(NSString *)infoStr
             fromScheme:(NSString *)schemeStr
               callback:(nullable CompletionBlock)completionBlock {
  if (completionBlock) {
    completionBlock(SimulatorStubResult());
  }
}

- (void)processAuth_V2Result:(NSURL *)resultUrl
             standbyCallback:(nullable CompletionBlock)completionBlock {
  if (completionBlock) {
    completionBlock(SimulatorStubResult());
  }
}

- (NSString *)currentVersion {
  return @"simulator-stub";
}

@end
