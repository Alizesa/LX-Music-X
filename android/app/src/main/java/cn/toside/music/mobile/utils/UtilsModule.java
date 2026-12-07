package cn.toside.music.mobile.utils;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.ComponentCallbacks2;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Rect;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.util.Log;
import android.view.Window;
import android.view.WindowManager;

import androidx.core.app.LocaleManagerCompat;
import androidx.core.content.FileProvider;
import androidx.core.os.LocaleListCompat;

import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.bridge.WritableNativeArray;
import com.facebook.react.uimanager.IllegalViewOperationException;
import com.facebook.react.uimanager.UIManagerModule;
import com.facebook.react.views.scroll.ReactScrollView;

import java.io.File;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Objects;

public class UtilsModule extends ReactContextBaseJavaModule implements ComponentCallbacks2 {
  private final ReactApplicationContext reactContext;
  private final RemoteAudioProbe audioProbes = new RemoteAudioProbe();
  private final CoverPrefetch coverPrefetch = new CoverPrefetch();

  private int listenerCount = 0;
  private boolean trimRegistered = false;
  private long lastTrimEventAt = 0;
  private BroadcastReceiver screenReceiver;

  UtilsEvent utilsEvent;

  UtilsModule(ReactApplicationContext reactContext) {
    super(reactContext);
    this.reactContext = reactContext;
    utilsEvent = new UtilsEvent(reactContext);
  }

  @Override
  public String getName() {
    return "UtilsModule";
  }

  @ReactMethod
  public void readLogRange(String path, int offset, int length, Promise promise) {
    try {
      File file = new File(path).getCanonicalFile();
      if (!reactContext.getFilesDir().getCanonicalFile().equals(file.getParentFile()) ||
          !("playback-debug.log".equals(file.getName()) || "playback-debug.log.1".equals(file.getName())) ||
          offset < 0 || length < 0 || length > 65537) {
        throw new IllegalArgumentException("Invalid log range");
      }
      try (RandomAccessFile input = new RandomAccessFile(file, "r")) {
        input.seek(offset);
        byte[] data = new byte[length];
        input.readFully(data);
        promise.resolve(new String(data, StandardCharsets.UTF_8));
      }
    } catch (Exception error) {
      promise.reject("LOG_READ_FAILED", error);
    }
  }

  @ReactMethod
  public void startRemoteAudioProbe(String id, String url, boolean inspectDuration, double timeoutMs, Promise promise) {
    audioProbes.start(id, url, inspectDuration, false, null, timeoutMs, promise);
  }

  @ReactMethod
  public void startCachedAudioProbe(String id, String url, double timeoutMs, Promise promise) {
    audioProbes.start(id, url, true, true, null, timeoutMs, promise);
  }

  @ReactMethod
  public void startCachedAudioProbeWithHint(String id, String url, String token, double timeoutMs, Promise promise) {
    audioProbes.start(id, url, true, true, token, timeoutMs, promise);
  }

  @ReactMethod
  public void cancelRemoteAudioProbe(String id) {
    audioProbes.cancel(id);
  }

  @ReactMethod
  public void startCoverPrefetch(int id, String url, Promise promise) {
    coverPrefetch.start(id, url, promise);
  }

  @ReactMethod
  public void cancelCoverPrefetch(int id) {
    coverPrefetch.cancel(id);
  }

  @ReactMethod
  public void stopScrollAnimation(int viewTag, Promise promise) {
    UIManagerModule uiManager = reactContext.getNativeModule(UIManagerModule.class);
    if (uiManager == null) {
      promise.reject("E_SCROLL_UI_MANAGER", "Scroll UI manager is unavailable");
      return;
    }
    // UIBlock 排在已提交的滚动命令之后；完成后 JS 才能发送新的定位。
    uiManager.addUIBlock(nativeViewHierarchyManager -> {
      try {
        android.view.View view = nativeViewHierarchyManager.resolveView(viewTag);
        if (!(view instanceof ReactScrollView)) {
          promise.reject("E_SCROLL_VIEW", "Expected a ReactScrollView");
          return;
        }
        ReactScrollView scrollView = (ReactScrollView) view;
        // RN 0.73 的 abortAnimation 只停止 OverScroller，ObjectAnimator 要单独取消。
        scrollView.getFlingAnimator().cancel();
        scrollView.abortAnimation();
        scrollView.getReactScrollViewScrollState().setFinalAnimatedPositionScroll(
            scrollView.getScrollX(), scrollView.getScrollY());
        promise.resolve(null);
      } catch (IllegalViewOperationException ignored) {
        // 页面已经卸载，没有仍需停止的滚动视图。
        promise.resolve(null);
      }
    });
  }

  @Override
  public void initialize() {
    super.initialize();
    registerScreenBroadcastReceiver();
    if (trimRegistered) return;
    reactContext.registerComponentCallbacks(this);
    trimRegistered = true;
  }

  @Override
  public void invalidate() {
    audioProbes.close();
    coverPrefetch.close();
    if (screenReceiver != null) {
      try {
        reactContext.unregisterReceiver(screenReceiver);
      } catch (IllegalArgumentException ignored) {}
      screenReceiver = null;
    }
    if (trimRegistered) {
      try {
        reactContext.unregisterComponentCallbacks(this);
      } catch (Exception ignored) {}
      trimRegistered = false;
    }
    super.invalidate();
  }

  @Override
  public void onTrimMemory(int level) {
    // 前台 moderate/low 不处理；后台级别才值得清闲置缓存
    if (level < 15) return;
    if (!reactContext.hasActiveReactInstance()) return;
    // 系统在后台可能高频回调，限制事件频率，避免 JS 线程被刷屏
    long now = SystemClock.elapsedRealtime();
    if (now - lastTrimEventAt < 5000) return;
    lastTrimEventAt = now;
    WritableMap params = Arguments.createMap();
    params.putInt("level", level);
    utilsEvent.sendEvent(utilsEvent.MEMORY_PRESSURE, params);
  }

  @Override
  public void onLowMemory() {
    onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_COMPLETE);
  }

  @Override
  public void onConfigurationChanged(Configuration newConfig) {}

  @ReactMethod
  public void addListener(String eventName) {
    if (listenerCount == 0) {
      // Set up any upstream listeners or background tasks as necessary
    }

    listenerCount += 1;
  }

  @ReactMethod
  public void removeListeners(Integer count) {
    listenerCount -= count;
    if (listenerCount == 0) {
      // Remove upstream listeners, stop unnecessary background tasks
    }
  }

  private void registerScreenBroadcastReceiver() {
    if (screenReceiver != null) return;
    final IntentFilter theFilter = new IntentFilter();
    /** System Defined Broadcast */
    theFilter.addAction(Intent.ACTION_SCREEN_ON);
    theFilter.addAction(Intent.ACTION_SCREEN_OFF);

    screenReceiver = new BroadcastReceiver() {
      @Override
      public void onReceive(Context context, Intent intent) {
        if (!reactContext.hasActiveReactInstance()) return;
        String strAction = intent.getAction();

        WritableMap params = Arguments.createMap();

        switch (Objects.requireNonNull(strAction)) {
          case Intent.ACTION_SCREEN_OFF:

            params.putString("state", "OFF");
            utilsEvent.sendEvent(utilsEvent.SCREEN_STATE, params);
            break;
          case Intent.ACTION_SCREEN_ON:
            params.putString("state", "ON");
            utilsEvent.sendEvent(utilsEvent.SCREEN_STATE, params);
            break;
        }
      }
    };

    reactContext.registerReceiver(screenReceiver, theFilter);
  }

  @ReactMethod
  public void exitApp() {
    // https://github.com/wumke/react-native-exit-app/blob/master/android/src/main/java/com/github/wumke/RNExitApp/RNExitAppModule.java
    // android.os.Process.killProcess(android.os.Process.myPid());

    // https://stackoverflow.com/questions/6330200/how-to-quit-android-application-programmatically
    Activity currentActivity = reactContext.getCurrentActivity();
    Log.d("Utils", "Exit app...");
    if (currentActivity == null) {
      Log.d("Utils", "killProcess");
      android.os.Process.killProcess(android.os.Process.myPid());
    } else {
      currentActivity.finishAndRemoveTask();
      System.exit(0);
    }
  }

  @ReactMethod
  public void getSupportedAbis(Promise promise) {
    // https://github.com/react-native-device-info/react-native-device-info/blob/ff8f672cb08fa39a887567d6e23e2f08778e8340/android/src/main/java/com/learnium/RNDeviceInfo/RNDeviceModule.java#L877
    WritableArray array = new WritableNativeArray();
    for (String abi : Build.SUPPORTED_ABIS) {
      array.pushString(abi);
    }
    promise.resolve(array);
  }

  private long getVersionCode(PackageInfo info) {
    return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode;
  }

  @ReactMethod
  public void getInstalledAppInfo(Promise promise) {
    try {
      PackageInfo info = reactContext.getPackageManager().getPackageInfo(reactContext.getPackageName(), 0);
      if (info.versionName == null || getVersionCode(info) <= 0) {
        promise.reject("E_APP_VERSION", "Installed package has invalid version information");
        return;
      }
      WritableMap result = Arguments.createMap();
      result.putString("version", info.versionName);
      result.putDouble("versionCode", (double) getVersionCode(info));
      promise.resolve(result);
    } catch (Exception e) {
      promise.reject("E_APP_VERSION", "Unable to read installed package version", e);
    }
  }

  @ReactMethod
  public void installApk(String filePath, String fileProviderAuthority, Promise promise) {
    try {
      File file = new File(filePath);
      if (!file.isFile() || !file.canRead() || file.length() == 0) {
        promise.reject("E_APK_FILE", "Downloaded APK is missing, empty or unreadable");
        return;
      }
      PackageManager packageManager = reactContext.getPackageManager();
      PackageInfo archive = packageManager.getPackageArchiveInfo(file.getAbsolutePath(), 0);
      PackageInfo installed = packageManager.getPackageInfo(reactContext.getPackageName(), 0);
      if (archive == null || !reactContext.getPackageName().equals(archive.packageName)) {
        promise.reject("E_APK_PACKAGE", "APK does not contain this application");
        return;
      }
      if (getVersionCode(archive) <= getVersionCode(installed)) {
        promise.reject("E_APK_VERSION", "APK version code must be newer than the installed application");
        return;
      }

      // FileProvider also supports Android 6 and exposes private cache files
      // without changing permissions on the APK or its parent directories.
      Uri contentUri = FileProvider.getUriForFile(reactContext, fileProviderAuthority, file);
      Intent intent = new Intent(Intent.ACTION_INSTALL_PACKAGE);
      intent.setDataAndType(contentUri, "application/vnd.android.package-archive");
      intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
      intent.putExtra(Intent.EXTRA_INSTALLER_PACKAGE_NAME, reactContext.getPackageName());
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
      reactContext.startActivity(intent);
      // This confirms that the system installer opened; it owns installation consent/results.
      promise.resolve(null);
    } catch (Exception e) {
      Log.e("Utils", "Unable to open APK installer", e);
      promise.reject("E_APK_INSTALL", "Unable to open APK installer", e);
    }
  }

  @ReactMethod
  public void screenkeepAwake() {
    // https://github.com/corbt/react-native-keep-awake/blob/master/android/src/main/java/com/corbt/keepawake/KCKeepAwake.java
    final Activity activity = getCurrentActivity();

    if (activity != null) {
      activity.runOnUiThread(() -> {
        activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
      });
    }
  }

  @ReactMethod
  public void screenUnkeepAwake() {
    // https://github.com/corbt/react-native-keep-awake/blob/master/android/src/main/java/com/corbt/keepawake/KCKeepAwake.java
    final Activity activity = getCurrentActivity();

    if (activity != null) {
      activity.runOnUiThread(() -> {
        activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
      });
    }
  }

  @ReactMethod
  public void isNotificationsEnabled(final Promise promise) {
    new Thread(() -> {
      boolean enabled = NotificationPermissionUtil.isNotificationsEnabled(
        reactContext.getApplicationContext());
      promise.resolve(enabled);
    }).start();
  }

  @ReactMethod
  public void openNotificationPermissionActivity(Promise promise) {
    new Thread(() -> {
      boolean result = NotificationPermissionUtil.openNotificationPermissionActivity(
        reactContext.getApplicationContext());
      promise.resolve(result);
    }).start();
  }

  @ReactMethod
  public void shareText(String shareTitle, String title, String text) {
    Intent shareIntent = new Intent(Intent.ACTION_SEND);
    shareIntent.setType("text/plain");
    shareIntent.putExtra(Intent.EXTRA_TEXT,text);
    shareIntent.putExtra(Intent.EXTRA_SUBJECT, title);
    Objects.requireNonNull(reactContext.getCurrentActivity()).startActivity(Intent.createChooser(shareIntent, shareTitle));
  }

  // https://stackoverflow.com/questions/73463341/in-per-app-language-how-to-get-app-locale-in-api-33-if-system-locale-is-diffe
  @ReactMethod
  public void getSystemLocales(Promise promise) {
    Locale locale = null;
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      LocaleListCompat list = LocaleManagerCompat.getSystemLocales(reactContext);
      if (!list.isEmpty()) {
        locale = list.get(0);
      } else {
        promise.resolve(null);
        return;
      }
    } else {
      locale = Locale.getDefault();
    }
    if (locale == null) {
      promise.resolve("");
      return;
    }

    // 格式化成 zh_cn、en_us 等
    String language = locale.getLanguage(); // zh, en
    String country = locale.getCountry();   // CN, US
    String localeStr;

    if (!country.isEmpty()) {
      localeStr = language.toLowerCase() + "_" + country.toLowerCase();
    } else {
      localeStr = language.toLowerCase();
    }

    promise.resolve(localeStr);
  }

  // https://github.com/Anthonyzou/react-native-full-screen/blob/master/android/src/main/java/com/rn/full/screen/FullScreen.java
  //  @ReactMethod
  //  public void onFullScreen() {
  //    UiThreadUtil.runOnUiThread(() -> {
  //      Activity currentActivity = reactContext.getCurrentActivity();
  //      if (currentActivity == null) return;
  //      currentActivity.getWindow().getDecorView().setSystemUiVisibility(
  //        View.SYSTEM_UI_FLAG_LAYOUT_STABLE
  //          | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
  //          | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
  //          | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION // hide nav bar
  //          | View.SYSTEM_UI_FLAG_FULLSCREEN // hide status bar
  //          | View.SYSTEM_UI_FLAG_IMMERSIVE
  //      );
  //    });
  //  }
  //  @ReactMethod
  //  public void offFullScreen() {
  //    UiThreadUtil.runOnUiThread(() -> {
  //      Activity currentActivity = reactContext.getCurrentActivity();
  //      if (currentActivity == null) return;
  //      currentActivity.getWindow().getDecorView().setSystemUiVisibility(
  //        View.SYSTEM_UI_FLAG_LAYOUT_STABLE
  //          | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
  //          | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
  //      );
  //    });
  //  }

  @ReactMethod
  public void getWindowSize(Promise promise) {
    WritableMap params = Arguments.createMap();

    Activity currentActivity = reactContext.getCurrentActivity();
    if (currentActivity == null) {
      params.putInt("width", 0);
      params.putInt("height", 0);
      promise.resolve(params);
      return;
    }
    // 获取当前应用可用区域大小
    Window window = currentActivity.getWindow();
    Rect rect = new Rect();
    window.getDecorView().getWindowVisibleDisplayFrame(rect);
    // View decorView = window.getDecorView();
    // int width = decorView.getMeasuredWidth();
    // int height = decorView.getMeasuredHeight();
    params.putInt("width", rect.width());
    params.putInt("height", rect.height());
    promise.resolve(params);
  }

  @ReactMethod
  public void isIgnoringBatteryOptimization(Promise promise) {
    new Thread(() -> {
      boolean result = BatteryOptimizationUtil.isIgnoringBatteryOptimization(
        reactContext.getApplicationContext(),
        reactContext.getPackageName()
      );
      promise.resolve(result);
    }).start();
  }

  @ReactMethod
  public void requestIgnoreBatteryOptimization(Promise promise) {
    new Thread(() -> {
      try {
        boolean result = BatteryOptimizationUtil.requestIgnoreBatteryOptimization(
          reactContext.getApplicationContext(),
          reactContext.getPackageName()
        );
        promise.resolve(result);
      } catch (Exception e) {
        promise.reject("ERROR", e);
      }
    }).start();
  }
}

