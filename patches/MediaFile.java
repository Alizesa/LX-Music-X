package com.localmediametadata;

import android.net.Uri;
import android.os.ParcelFileDescriptor;
import androidx.documentfile.provider.DocumentFile;
import com.facebook.react.bridge.ReactApplicationContext;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/** Dependency adapter: closing always discards staging. Only a successful writer may publish it. */
public class MediaFile {
  private final ReactApplicationContext context;
  private final File file;
  private final DocumentFile doc;
  private ParcelFileDescriptor descriptor;
  private File temp;

  MediaFile(ReactApplicationContext context, String path) {
    this.context = context;
    if (Utils.isContentUri(path)) {
      Uri uri = Uri.parse(path);
      // Media operations target a file, including /tree/.../document/... children, never the tree root.
      doc = DocumentFile.fromSingleUri(context, uri);
      if (doc == null) throw new IllegalArgumentException("Invalid media document");
      file = null;
    } else {
      doc = null;
      file = Utils.parsePathToFile(path);
    }
  }

  public boolean isDocFile() { return doc != null; }
  public boolean exists() { return isDocFile() ? doc.exists() : file.exists(); }
  public String getName() { return isDocFile() ? doc.getName() : file.getName(); }
  public long size() { return isDocFile() ? doc.length() : file.length(); }

  private static void copy(InputStream in, OutputStream out, long expected) throws IOException {
    if (in == null || out == null) throw new IOException("Unable to open media stream");
    byte[] buffer = new byte[64 * 1024];
    long total = 0;
    for (int n; (n = in.read(buffer)) != -1;) { out.write(buffer, 0, n); total += n; }
    if (expected > 0 && total != expected) throw new IOException("Incomplete media copy");
  }

  void copyTo(File target) throws IOException {
    long expected = size();
    try (InputStream in = isDocFile() ? Utils.createInputStream(context, doc) : Utils.createInputStream(file);
         OutputStream out = Utils.createOutputStream(target)) { copy(in, out, expected); }
  }

  void copyFrom(File complete) throws IOException {
    if (complete.length() <= 0) throw new IOException("Empty media staging file");
    try (InputStream in = Utils.createInputStream(complete);
         OutputStream out = isDocFile() ? context.getContentResolver().openOutputStream(doc.getUri(), "wt") : Utils.createOutputStream(file)) {
      copy(in, out, complete.length());
    }
  }

  public File getTempFile() throws IOException {
    String name = getName();
    String ext = name == null ? "" : Utils.getFileExtension(name);
    if (!ext.matches("[A-Za-z0-9]{1,12}")) ext = "tmp";
    File dir = new File(context.getCacheDir(), "local-media-metadata-temp-file");
    if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) throw new IOException("Cannot create media staging directory");
    temp = File.createTempFile("tag-", "." + ext, dir);
    copyTo(temp); // If the copy/close fails, closeFile only deletes this partial copy.
    return temp;
  }

  public File getFile(boolean write) throws IOException {
    if (write) return getTempFile(); // A failed tagger must never modify the original through /proc/self/fd.
    if (!isDocFile()) return file;
    try {
      descriptor = context.getContentResolver().openFileDescriptor(doc.getUri(), "r");
      if (descriptor != null) {
        File linked = new DescriptorFile("/proc/self/fd/" + descriptor.getFd(), getName());
        if (linked.canRead()) return linked;
      }
    } catch (Exception ignored) {}
    closeFile();
    return getTempFile();
  }

  // Legacy individual tag operations. A failed provider write leaves the complete staging file for recovery.
  public void commitFile() throws IOException {
    if (temp == null) throw new IOException("No completed media staging file");
    File complete = temp;
    temp = null;
    try { copyFrom(complete); }
    catch (Exception error) { throw new IOException("Could not write media; recovery copy: " + complete, error); }
    complete.delete();
  }

  public void closeFile() throws IOException {
    try { if (descriptor != null) descriptor.close(); }
    finally {
      descriptor = null;
      if (temp != null) { temp.delete(); temp = null; }
    }
  }
}
