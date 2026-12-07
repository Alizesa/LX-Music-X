package cn.toside.music.mobile.utils;

import com.facebook.datasource.DataSource;
import com.facebook.drawee.backends.pipeline.Fresco;
import com.facebook.react.bridge.Promise;

public final class CoverPrefetchTest {
  private static final String URL = "https://fixture/cover";

  private static final class Result implements Promise {
    Object result;
    @Override public void resolve(Object value) { set(value); }
    @Override public void reject(String code, Throwable error) { set(error); }
    private void set(Object value) {
      check(result == null, "bridge Promise settled twice");
      result = value;
    }
  }

  public static void main(String[] args) {
    CoverPrefetch owner = new CoverPrefetch();
    for (int id = 1; id <= 200; id++) {
      Result cancelled = new Result();
      owner.start(id, URL, cancelled);
      DataSource<Void> source = Fresco.last;
      // Closing a DataSource need not deliver a result or failure to its subscriber.
      source.notifyCancellation = id % 2 == 0;
      owner.cancel(id);
      check(Boolean.FALSE.equals(cancelled.result) && source.closed, "cancel must settle and close");
      source.success(); // a callback already dispatched before close cannot settle twice
    }

    Result replaced = new Result();
    owner.start(201, URL, replaced);
    DataSource<Void> old = Fresco.last;
    Result selected = new Result();
    owner.start(202, URL, selected);
    DataSource<Void> latest = Fresco.last;
    check(Boolean.FALSE.equals(replaced.result) && old.closed, "start must retire the old owner");
    owner.cancel(201);
    old.failure();
    check(selected.result == null && !latest.closed, "old callbacks cannot affect new requests");
    latest.success();
    check(Boolean.TRUE.equals(selected.result) && latest.closed, "success must settle and close");

    Result failed = new Result();
    owner.start(203, URL, failed);
    Fresco.last.failure();
    check(failed.result instanceof Throwable && Fresco.last.closed, "failure must settle and close");

    Result invalidated = new Result();
    owner.start(204, URL, invalidated);
    owner.close();
    owner.close();
    check(Boolean.FALSE.equals(invalidated.result) && Fresco.last.closed, "invalidate must settle and close");
    Result late = new Result();
    DataSource<Void> previous = Fresco.last;
    owner.start(205, URL, late);
    check(Boolean.FALSE.equals(late.result) && Fresco.last == previous, "closed owner must not start I/O");
  }

  private static void check(boolean condition, String message) {
    if (!condition) throw new AssertionError(message);
  }
}
