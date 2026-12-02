// WebKit exposes video Live Text only through its internal feature API.
// Keep normal text interaction enabled so chat selection/copying still works.
@interface WKPreferences (ChatLiveText)
+ (NSArray *)_features;
- (void)_setEnabled:(BOOL)enabled forFeature:(id)feature;
@end

@protocol ChatWebKitFeature
- (NSString *)key;
@end

static const NSUInteger kChatUndoLimit = 50;

static NSUndoManager *chat_undo_manager(WKWebView *webview) {
  if (!webview)
    return nil;
  NSUndoManager *undo = webview.undoManager;
  if (!undo)
    undo = webview.window.undoManager;
  return undo;
}

static void chat_apply_undo_limit(NSUndoManager *undo) {
  if (undo && (undo.levelsOfUndo == 0 || undo.levelsOfUndo > kChatUndoLimit)) {
    undo.levelsOfUndo = kChatUndoLimit;
  }
}

static void chat_configure_undo(WKWebView *webview) {
  chat_apply_undo_limit(chat_undo_manager(webview));
}

static void chat_reset_undo(WKWebView *webview) {
  NSUndoManager *undo = chat_undo_manager(webview);
  if (!undo)
    return;
  chat_apply_undo_limit(undo);
  [undo removeAllActions];
}

static void do_chat_reset_undo(webview_t w, void *) {
  WKWebView *webview = (WKWebView *)webview_get_native_handle(
      w, WEBVIEW_NATIVE_HANDLE_KIND_BROWSER_CONTROLLER);
  if (webview) {
    chat_reset_undo(webview);
  }
}

static void chat_configure_webview(WKWebView *webview) {
  if (!webview)
    return;

  chat_configure_undo(webview);

  WKPreferences *preferences = webview.configuration.preferences;
  if (![WKPreferences respondsToSelector:@selector(_features)] ||
      ![preferences respondsToSelector:@selector(_setEnabled:forFeature:)])
    return;

  for (id<ChatWebKitFeature> feature in [WKPreferences _features]) {
    if ([(id)feature respondsToSelector:@selector(key)] &&
        [feature.key isEqualToString:@"TextRecognitionInVideosEnabled"]) {
      [preferences _setEnabled:NO forFeature:feature];
      break;
    }
  }
}
