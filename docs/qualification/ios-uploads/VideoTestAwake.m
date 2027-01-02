// Include only in the signed Rumazi Test device harness. No background assertion.
#import <UIKit/UIKit.h>

@interface RumaziVideoTestAwake : NSObject
@end

@implementation RumaziVideoTestAwake
+ (void)load {
  dispatch_async(dispatch_get_main_queue(), ^{
    if (![NSBundle.mainBundle.bundleIdentifier isEqualToString:@"com.passporttravelbuddy.app.test"]) return;
    UIApplication *app = UIApplication.sharedApplication;
    NSFileManager *files = NSFileManager.defaultManager;
    NSString *signal = [NSHomeDirectory() stringByAppendingPathComponent:@"Documents/rumazi-test-allow-idle"];
    __block NSTimer *watch = nil;
    __block BOOL previous = NO;
    void (^end)(NSNotification *) = ^(NSNotification *note) {
      if (!watch) return;
      [watch invalidate];
      watch = nil;
      app.idleTimerDisabled = previous;
    };
    void (^begin)(NSNotification *) = ^(NSNotification *note) {
      if (watch || app.applicationState != UIApplicationStateActive) return;
      previous = app.idleTimerDisabled;
      app.idleTimerDisabled = YES;
      // The host signals when the first PUT arrives. Restore normal Auto-Lock
      // for this run. Unlocking or returning to the app starts a new interval.
      watch = [NSTimer scheduledTimerWithTimeInterval:0.5 repeats:YES block:^(NSTimer *timer) {
        if (![files fileExistsAtPath:signal]) return;
        if ([files removeItemAtPath:signal error:nil]) end(nil);
      }];
    };
    NSNotificationCenter *nc = NSNotificationCenter.defaultCenter;
    [nc addObserverForName:UIApplicationDidBecomeActiveNotification object:app queue:NSOperationQueue.mainQueue usingBlock:begin];
    [nc addObserverForName:UIApplicationWillResignActiveNotification object:app queue:NSOperationQueue.mainQueue usingBlock:end];
    begin(nil);
  });
}
@end
