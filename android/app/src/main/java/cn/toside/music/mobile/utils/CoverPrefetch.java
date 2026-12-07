package cn.toside.music.mobile.utils;

import android.net.Uri;

import com.facebook.common.executors.CallerThreadExecutor;
import com.facebook.datasource.BaseDataSubscriber;
import com.facebook.datasource.DataSource;
import com.facebook.drawee.backends.pipeline.Fresco;
import com.facebook.imagepipeline.request.ImageRequestBuilder;
import com.facebook.react.bridge.Promise;

/** One disk prefetch at a time. Closing a Fresco source is not a bridge result. */
final class CoverPrefetch {
  private Request current;
  private boolean closed;

  synchronized void start(int id, String uri, Promise promise) {
    if (closed) {
      promise.resolve(false);
      return;
    }
    if (current != null) finish(current, false, null);

    DataSource<Void> source;
    try {
      source = Fresco.getImagePipeline().prefetchToDiskCache(
          ImageRequestBuilder.newBuilderWithSource(Uri.parse(uri)).build(), this);
    } catch (RuntimeException error) {
      promise.reject("E_COVER_PREFETCH", error);
      return;
    }
    Request request = current = new Request(id, source, promise);
    try {
      source.subscribe(request, CallerThreadExecutor.getInstance());
    } catch (RuntimeException error) {
      finish(request, false, error);
    }
  }

  synchronized void cancel(int id) {
    if (current != null && current.id == id) finish(current, false, null);
  }

  synchronized void close() {
    closed = true;
    if (current != null) finish(current, false, null);
  }

  private synchronized void finish(Request request, boolean success, Throwable error) {
    if (current != request) return;
    // Before notifying either side: closing a source may call onCancellation synchronously.
    current = null;
    try {
      if (error == null) request.promise.resolve(success);
      else request.promise.reject("E_COVER_PREFETCH", error);
    } finally {
      request.source.close();
    }
  }

  private final class Request extends BaseDataSubscriber<Void> {
    final int id;
    final DataSource<Void> source;
    final Promise promise;

    Request(int id, DataSource<Void> source, Promise promise) {
      this.id = id;
      this.source = source;
      this.promise = promise;
    }

    @Override
    protected void onNewResultImpl(DataSource<Void> dataSource) {
      if (dataSource.isFinished()) finish(this, true, null);
    }

    @Override
    protected void onFailureImpl(DataSource<Void> dataSource) {
      finish(this, false, dataSource.getFailureCause());
    }

    @Override
    public void onCancellation(DataSource<Void> dataSource) {
      finish(this, false, null);
    }
  }
}
