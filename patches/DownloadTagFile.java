package com.localmediametadata;

import java.io.File;
import java.io.IOException;

/** SAF cannot atomically replace a document while retaining its URI. Keep a replayable file until close succeeds. */
final class DownloadTagFile {
  interface Stage { File prepare() throws Exception; }
  interface Sink { void replace(File ready) throws Exception; }

  static final class WritebackException extends IOException {
    WritebackException(File ready, Exception error) { super("Could not finish saving audio. Retry to restore the complete copy: " + ready, error); }
  }

  static boolean publish(File ready, Stage stage, Sink sink) throws Exception {
    if (!ready.isFile()) {
      File dir = ready.getParentFile();
      if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new IOException("Cannot create tag recovery directory");
      File complete = stage.prepare(); // The preparer discards partial files on failure.
      try {
        if (complete.length() == 0 || !complete.renameTo(ready)) throw new IOException("Cannot prepare complete tagged audio");
      } finally { complete.delete(); }
    }
    return replay(ready, sink);
  }

  static boolean replay(File ready, Sink sink) throws WritebackException {
    try { sink.replace(ready); }
    catch (Exception error) { throw new WritebackException(ready, error); }
    return ready.delete();
  }
}
