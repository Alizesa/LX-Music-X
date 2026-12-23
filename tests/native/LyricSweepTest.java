package cn.toside.music.mobile.lyric;

import java.util.ArrayList;

public final class LyricSweepTest {
  private static final LyricSweep sweep = new LyricSweep();
  private static final double IDLE = Double.POSITIVE_INFINITY;

  // Each array is the sequence of measured caret positions on one visual row.
  private static LyricSweep.Rows rows(float[]... carets) {
    int[] offsets = new int[carets.length + 1];
    for (int i = 0; i < carets.length; i++) offsets[i + 1] = offsets[i] + carets[i].length - 1;
    return new LyricSweep.Rows() {
      public int lineAt(int offset) {
        int i = 0;
        while (offset >= offsets[i + 1]) i++;
        return i;
      }
      public int lineEnd(int line) { return offsets[line + 1]; }
      public int top(int line) { return 10 + line * 20; }
      public int bottom(int line) { return top(line) + 20; }
      public float x(int line, int offset) { return carets[line][offset - offsets[line]]; }
    };
  }

  private static void frame(double time, double next, float... expected) {
    ArrayList<Float> actual = new ArrayList<>();
    double wait = sweep.fill(time, (left, top, right, bottom) -> {
      actual.add(left); actual.add((float) top); actual.add(right); actual.add((float) bottom);
    });
    if (wait != next || actual.size() != expected.length) {
      throw new AssertionError("at " + time + " wait=" + wait + " mask=" + actual);
    }
    for (int i = 0; i < expected.length; i++) {
      if (!(Math.abs(actual.get(i) - expected[i]) < 0.001f)) {
        throw new AssertionError("at " + time + " mask=" + actual + " expected[" + i + "]=" + expected[i]);
      }
    }
  }

  public static void main(String[] args) {
    // Single held glyph: several positions within the same character and a backward seek.
    sweep.measure(rows(new float[]{20, 100}), 1, new double[]{1, 1000, 2000});
    frame(950, 50);
    frame(1000, 0);
    frame(1250, 0, 20, 10, 40, 30);
    frame(1500, 0, 20, 10, 60, 30);
    frame(1512.5, 0, 20, 10, 61, 30);
    frame(2000, IDLE, 20, 10, 100, 30);
    frame(1125, 0, 20, 10, 30, 30);

    // A wrapped word covers 60px then 20px, not half of its duration on each row.
    sweep.measure(rows(new float[]{12, 72}, new float[]{32, 52}), 2, new double[]{2, 0, 800});
    frame(400, 0, 12, 10, 52, 30);
    frame(600, 0, 12, 10, 72, 30);
    frame(700, 0, 12, 10, 72, 30, 32, 30, 42, 50);
    frame(800, IDLE, 12, 10, 72, 30, 32, 30, 52, 50);

    // Independent word timing, including a gap, a zero-duration word and RTL direction.
    sweep.measure(rows(new float[]{90, 50, 40}), 2, new double[]{1, 0, 400, 2, 1200, 1200});
    frame(100, 0, 80, 10, 90, 30);
    frame(400, 800, 50, 10, 90, 30);
    frame(1200, IDLE, 50, 10, 90, 30, 40, 10, 50, 30);
    sweep.measure(rows(new float[]{0, 5, 45}), 2, new double[]{1, 0, 100, 2, 50, 250});
    frame(75, 0, 0, 10, 3.75f, 30, 5, 10, 10, 30);

    // Bad or replaced timing data must never reuse the previous layout or keep animating.
    sweep.measure(rows(new float[]{0, 30}), 1, new double[]{2, 0, 100});
    frame(1, IDLE);
    sweep.measure(rows(new float[]{0, 30}), 1, new double[]{1, 30, 0});
    frame(1, IDLE);
    sweep.measure(rows(new float[]{0, 30}), 1, new double[]{1, 0, 100});
    sweep.clear();
    frame(1, IDLE);
  }
}
