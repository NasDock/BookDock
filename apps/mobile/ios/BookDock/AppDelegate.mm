#import "AppDelegate.h"

#import <React/RCTBundleURLProvider.h>
#import <React/RCTLinkingManager.h>

@interface RCTAppDelegate (BookDockSceneWindow)
- (void)loadReactNativeWindow:(NSDictionary *)launchOptions;
@end

@interface AppDelegate ()
@property (nonatomic, strong) UIWindowScene *pendingWindowScene;
- (void)attachWindowToScene:(UIWindowScene *)windowScene;
@end

@implementation AppDelegate

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions
{
  self.moduleName = @"main";

  // You can add your custom initial props in the dictionary below.
  // They will be passed down to the ViewController used by React Native.
  self.initialProps = @{};

  self.automaticallyLoadReactNativeWindow = NO;
  BOOL result = [super application:application didFinishLaunchingWithOptions:launchOptions];

  // Scene lifecycle: create the RN window only after the root view factory exists,
  // then attach it to the connected window scene (created before or after this call).
  if (!self.window) {
    [self loadReactNativeWindow:launchOptions ?: @{}];
  }
  AppDelegate *shared = (AppDelegate *)UIApplication.sharedApplication.delegate;
  if (shared.pendingWindowScene && shared.window) {
    [shared attachWindowToScene:shared.pendingWindowScene];
  }
  return result;
}

- (void)attachWindowToScene:(UIWindowScene *)windowScene
{
  self.window.frame = windowScene.coordinateSpace.bounds;
  self.window.windowScene = windowScene;
  [self.window makeKeyAndVisible];
}

- (NSURL *)sourceURLForBridge:(RCTBridge *)bridge
{
  return [self bundleURL];
}

- (NSURL *)bundleURL
{
#if DEBUG
  return [[RCTBundleURLProvider sharedSettings] jsBundleURLForBundleRoot:@".expo/.virtual-metro-entry"];
#else
  return [[NSBundle mainBundle] URLForResource:@"main" withExtension:@"jsbundle"];
#endif
}

// Linking API
- (BOOL)application:(UIApplication *)application openURL:(NSURL *)url options:(NSDictionary<UIApplicationOpenURLOptionsKey,id> *)options {
  return [super application:application openURL:url options:options] || [RCTLinkingManager application:application openURL:url options:options];
}

// Universal Links
- (BOOL)application:(UIApplication *)application continueUserActivity:(nonnull NSUserActivity *)userActivity restorationHandler:(nonnull void (^)(NSArray<id<UIUserActivityRestoring>> * _Nullable))restorationHandler {
  BOOL result = [RCTLinkingManager application:application continueUserActivity:userActivity restorationHandler:restorationHandler];
  return [super application:application continueUserActivity:userActivity restorationHandler:restorationHandler] || result;
}

// Explicitly define remote notification delegates to ensure compatibility with some third-party libraries
- (void)application:(UIApplication *)application didRegisterForRemoteNotificationsWithDeviceToken:(NSData *)deviceToken
{
  return [super application:application didRegisterForRemoteNotificationsWithDeviceToken:deviceToken];
}

// Explicitly define remote notification delegates to ensure compatibility with some third-party libraries
- (void)application:(UIApplication *)application didFailToRegisterForRemoteNotificationsWithError:(NSError *)error
{
  return [super application:application didFailToRegisterForRemoteNotificationsWithError:error];
}

// Explicitly define remote notification delegates to ensure compatibility with some third-party libraries
- (void)application:(UIApplication *)application didReceiveRemoteNotification:(NSDictionary *)userInfo fetchCompletionHandler:(void (^)(UIBackgroundFetchResult))completionHandler
{
  return [super application:application didReceiveRemoteNotification:userInfo fetchCompletionHandler:completionHandler];
}


// UIScene lifecycle support (required for apps built with iOS 26+ SDK)
- (UISceneConfiguration *)application:(UIApplication *)application configurationForConnectingSceneSession:(UISceneSession *)connectingSceneSession options:(UISceneConnectionOptions *)options API_AVAILABLE(ios(13.0))
{
  UISceneConfiguration *configuration = [[UISceneConfiguration alloc] initWithName:@"Default Configuration" sessionRole:connectingSceneSession.role];
  configuration.delegateClass = [AppDelegate class];
  return configuration;
}

- (void)scene:(UIScene *)scene willConnectToSession:(UISceneSession *)session options:(UISceneConnectionOptions *)connectionOptions API_AVAILABLE(ios(13.0))
{
  // UIKit instantiates a separate delegate instance for the scene (delegateClass).
  // The RN window lives on the UIApplication delegate, so attach through it.
  AppDelegate *appDelegate = (AppDelegate *)UIApplication.sharedApplication.delegate;
  if ([scene isKindOfClass:[UIWindowScene class]] && [appDelegate isKindOfClass:[AppDelegate class]]) {
    UIWindowScene *windowScene = (UIWindowScene *)scene;
    appDelegate.pendingWindowScene = windowScene;
    if (appDelegate.window) {
      [appDelegate attachWindowToScene:windowScene];
    }
  }
}

@end
