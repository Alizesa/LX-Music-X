package cn.toside.music.mobile.lyric;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Path;
import android.graphics.Region;
import android.os.Build;
import android.os.SystemClock;
import android.text.Layout;
import android.view.View;
import android.widget.TextView;

import com.facebook.react.views.view.ReactViewGroup;

/** Two identically laid out RN Text children, clipped to complementary parts of the same mask. */
public final class LyricSweepView extends ReactViewGroup implements LyricSweep.Rows {
  private static final double[] EMPTY = new double[0];
  private static final int BOTH = -1, UNPLAYED = 0, PLAYED = 1;
  private final LyricSweep sweep = new LyricSweep();
  private final Path played = new Path();
  private final LyricSweep.Mask mask = (left, top, right, bottom) ->
      played.addRect(left, top, right, bottom, Path.Direction.CW);
  private double[] timings = EMPTY;
  private double positionMs, anchorMs, rate;
  private Layout measured;
  private CharSequence measuredText;
  private int originX, originY, width, gravity;
  private int layer = UNPLAYED;
  private boolean scheduled;
  private final Runnable tick = () -> {
    scheduled = false;
    invalidate();
  };

  public LyricSweepView(Context context) {
    super(context);
  }

  void setClock(double time, double at, double speed) {
    cancelTick();
    positionMs = time;
    // RN's native performance.now() and Android uptime share CLOCK_MONOTONIC. A remote JS
    // debugger can use a different epoch; in that case start from receipt instead.
    long now = SystemClock.uptimeMillis();
    anchorMs = Math.abs(now - at) < 60000 ? at : now;
    rate = speed;
    invalidate();
  }

  void setTimings(double[] values) {
    cancelTick();
    timings = values;
    resetLayout();
    invalidate();
  }

  private void cancelTick() {
    if (!scheduled) return;
    removeCallbacks(tick);
    scheduled = false;
  }

  private void resetLayout() {
    measured = null;
    measuredText = null;
    sweep.clear();
    played.rewind();
  }

  private void updateMask(TextView text, Layout layout) {
    int x = text.getLeft() + text.getCompoundPaddingLeft() - text.getScrollX();
    int y = text.getTop() + text.getTotalPaddingTop() - text.getScrollY();
    if (layout != measured || measuredText != layout.getText() || width != layout.getWidth()
        || gravity != text.getGravity() || originX != x || originY != y) {
      measured = layout;
      measuredText = layout.getText();
      width = layout.getWidth();
      gravity = text.getGravity();
      originX = x;
      originY = y;
      sweep.measure(this, measuredText.length(), timings);
    }

    played.rewind();
    double time = positionMs + Math.max(0, SystemClock.uptimeMillis() - anchorMs) * rate;
    double wait = sweep.fill(time, mask);
    if (wait == Double.POSITIVE_INFINITY) {
      layer = PLAYED;
      return;
    }
    layer = played.isEmpty() ? UNPLAYED : BOTH;
    if (rate <= 0 || !isShown() || getWindowVisibility() != VISIBLE) return;
    scheduled = true;
    if (wait == 0) postOnAnimation(tick);
    else postDelayed(tick, (long) Math.ceil(wait / rate));
  }

  @Override
  protected void dispatchDraw(Canvas canvas) {
    cancelTick();
    layer = UNPLAYED;
    TextView text = getChildCount() == 2 && getChildAt(UNPLAYED) instanceof TextView
        ? (TextView) getChildAt(UNPLAYED) : null;
    Layout layout = text == null ? null : text.getLayout();
    if (layout != null) updateMask(text, layout);
    super.dispatchDraw(canvas);
    // TextView may create its first Layout while drawing. Retry only once it actually exists.
    if (text != null && layout == null && text.getLayout() != null) invalidate();
  }

  @Override
  protected boolean drawChild(Canvas canvas, View child, long drawingTime) {
    if (layer != BOTH) return child == getChildAt(layer) && super.drawChild(canvas, child, drawingTime);
    int saved = canvas.save();
    try {
      // Never paint the inactive color underneath a translucent active color.
      if (child == getChildAt(PLAYED)) canvas.clipPath(played);
      else if (Build.VERSION.SDK_INT >= 26) canvas.clipOutPath(played);
      else canvas.clipPath(played, Region.Op.DIFFERENCE);
      return super.drawChild(canvas, child, drawingTime);
    } finally {
      canvas.restoreToCount(saved);
    }
  }

  @Override public int lineAt(int offset) { return measured.getLineForOffset(offset); }
  @Override public int lineEnd(int line) { return measured.getLineEnd(line); }
  @Override public int top(int line) { return originY + measured.getLineTop(line); }
  @Override public int bottom(int line) { return originY + measured.getLineBottom(line); }

  @Override
  public float x(int line, int offset) {
    // At a wrap, getPrimaryHorizontal(end) already belongs to the next row.
    float left = measured.getLineLeft(line), right = measured.getLineRight(line);
    boolean rtl = measured.getParagraphDirection(line) < 0;
    if (offset == measured.getLineStart(line)) return originX + (rtl ? right : left);
    if (offset == measured.getLineEnd(line)) return originX + (rtl ? left : right);
    return originX + Math.max(left, Math.min(right, measured.getPrimaryHorizontal(offset)));
  }

  @Override
  protected void onAttachedToWindow() {
    super.onAttachedToWindow();
    // A clipped FlatList cell can return with no prop changes. Redraw at the current clock.
    invalidate();
  }

  @Override
  protected void onVisibilityChanged(View changedView, int visibility) {
    super.onVisibilityChanged(changedView, visibility);
    if (visibility == VISIBLE) invalidate();
    else cancelTick();
  }

  @Override
  protected void onWindowVisibilityChanged(int visibility) {
    super.onWindowVisibilityChanged(visibility);
    if (visibility == VISIBLE) invalidate();
    else cancelTick();
  }

  @Override
  protected void onDetachedFromWindow() {
    cancelTick();
    resetLayout();
    super.onDetachedFromWindow();
  }

  void release() {
    cancelTick();
    rate = 0;
    timings = EMPTY;
    resetLayout();
  }
}
