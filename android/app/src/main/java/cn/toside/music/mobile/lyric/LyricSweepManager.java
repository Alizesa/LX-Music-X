package cn.toside.music.mobile.lyric;

import androidx.annotation.Nullable;
import com.facebook.react.bridge.ReadableArray;
import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.uimanager.ThemedReactContext;
import com.facebook.react.uimanager.ViewGroupManager;
import com.facebook.react.uimanager.annotations.ReactProp;

public final class LyricSweepManager extends ViewGroupManager<LyricSweepView> {
  @Override
  public String getName() {
    return "LXWordLyricSweep";
  }

  @Override
  protected LyricSweepView createViewInstance(ThemedReactContext context) {
    return new LyricSweepView(context);
  }

  @ReactProp(name = "timings")
  public void setTimings(LyricSweepView view, @Nullable ReadableArray values) {
    double[] timings = new double[values == null ? 0 : values.size()];
    for (int i = 0; i < timings.length; i++) timings[i] = values.getDouble(i);
    view.setTimings(timings);
  }

  @ReactProp(name = "clock")
  public void setClock(LyricSweepView view, @Nullable ReadableMap clock) {
    if (clock == null) view.setClock(0, 0, 0);
    else view.setClock(clock.getDouble("time"), clock.getDouble("at"), clock.getDouble("rate"));
  }

  @Override
  public void onDropViewInstance(LyricSweepView view) {
    view.release();
    super.onDropViewInstance(view);
  }
}
