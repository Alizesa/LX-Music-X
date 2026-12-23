package cn.toside.music.mobile.lyric;

import java.util.ArrayList;

/** A word can span several visual rows. Split its duration by measured advance, not character count. */
final class LyricSweep {
  interface Rows {
    int lineAt(int offset);
    int lineEnd(int line);
    int top(int line);
    int bottom(int line);
    float x(int line, int offset);
  }

  interface Mask {
    void fill(float left, int top, float right, int bottom);
  }

  private static final class Part {
    final float from, to;
    final int top, bottom;
    double start, end;

    Part(float from, float to, int top, int bottom) {
      this.from = from;
      this.to = to;
      this.top = top;
      this.bottom = bottom;
    }
  }

  private final ArrayList<Part> parts = new ArrayList<>();

  void clear() {
    parts.clear();
  }

  // Each triple contains an exclusive UTF-16 offset and absolute start/end times in milliseconds.
  void measure(Rows rows, int length, double[] timings) {
    clear();
    if (timings.length == 0 || timings.length % 3 != 0 || timings[timings.length - 3] != length) return;
    int offset = 0;
    for (int i = 0; i < timings.length; i += 3) {
      int end = (int) timings[i];
      double startMs = timings[i + 1], endMs = timings[i + 2];
      if (end <= offset || end > length || !(startMs >= 0 && endMs >= startMs && endMs <= Integer.MAX_VALUE)) {
        clear();
        return;
      }
      int first = parts.size();
      double width = 0;
      int line = rows.lineAt(offset);
      while (offset < end) {
        int next = Math.min(end, rows.lineEnd(line));
        if (next <= offset) {
          clear();
          return;
        }
        float from = rows.x(line, offset), to = rows.x(line, next);
        if (from != to) {
          parts.add(new Part(from, to, rows.top(line), rows.bottom(line)));
          width += Math.abs(to - from);
        }
        offset = next;
        line++;
      }
      double used = 0;
      for (int j = first; j < parts.size(); j++) {
        Part part = parts.get(j);
        part.start = startMs + (endMs - startMs) * used / width;
        used += Math.abs(part.to - part.from);
        part.end = j == parts.size() - 1 ? endMs : startMs + (endMs - startMs) * used / width;
      }
    }
  }

  // Audio milliseconds until the next change. Zero requests a frame, infinity stops invalidation.
  double fill(double time, Mask mask) {
    double wait = Double.POSITIVE_INFINITY;
    for (int i = 0; i < parts.size(); i++) {
      Part part = parts.get(i);
      if (time < part.start) {
        wait = Math.min(wait, part.start - time);
        continue;
      }
      float edge = part.to;
      if (time < part.end) {
        wait = 0;
        edge = part.from + (part.to - part.from) * (float) ((time - part.start) / (part.end - part.start));
      }
      if (edge != part.from) mask.fill(Math.min(part.from, edge), part.top, Math.max(part.from, edge), part.bottom);
    }
    return wait;
  }
}
