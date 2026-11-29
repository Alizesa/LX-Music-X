package com.localmediametadata;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;

public final class DownloadTagFileTest {
  public static void run() throws Exception {
    Path dir = Files.createTempDirectory("lx-tag-recovery-");
    Path original = dir.resolve("audio.flac"), work = dir.resolve("work.flac");
    File ready = dir.resolve("receipt.ready").toFile();
    byte[] clean = {0, 1, 2}, tagged = {9, 0, 1, 2};
    try {
      Files.write(original, clean);
      try {
        DownloadTagFile.publish(ready, () -> { Files.write(work, new byte[] {0}); throw new IOException("staging full"); },
            file -> { throw new AssertionError("opened original after failed staging"); });
        throw new AssertionError("expected preparation failure");
      } catch (IOException expected) {
        if (expected instanceof DownloadTagFile.WritebackException || ready.exists() || !Arrays.equals(Files.readAllBytes(original), clean)) throw new AssertionError(expected);
      }
      try {
        DownloadTagFile.publish(ready, () -> Files.write(work, tagged).toFile(), file -> {
          Files.write(original, new byte[] {9}); throw new IOException("provider close failed");
        });
        throw new AssertionError("expected failed publish");
      } catch (DownloadTagFile.WritebackException expected) {
        if (Files.size(original) != 1 || !Arrays.equals(Files.readAllBytes(ready.toPath()), tagged)) throw new AssertionError("lost recovery copy");
      }
      boolean retired = DownloadTagFile.publish(ready, () -> { throw new AssertionError("re-read the partial original"); },
          file -> Files.write(original, Files.readAllBytes(file.toPath())));
      if (!retired || ready.exists() || !Arrays.equals(Files.readAllBytes(original), tagged)) throw new AssertionError("did not roll forward");
    } finally {
      Files.deleteIfExists(work); Files.deleteIfExists(ready.toPath()); Files.deleteIfExists(original); Files.deleteIfExists(dir);
    }
  }
}
