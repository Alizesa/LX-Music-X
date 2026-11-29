package com.localmediametadata;

import android.os.Bundle;
import android.util.Log;
import com.facebook.react.bridge.ReactApplicationContext;
import org.jaudiotagger.audio.AudioFile;
import org.jaudiotagger.audio.AudioFileIO;
import org.jaudiotagger.tag.FieldKey;
import org.jaudiotagger.tag.Tag;
import org.jaudiotagger.tag.flac.FlacTag;
import org.jaudiotagger.tag.images.Artwork;
import org.jaudiotagger.tag.images.ArtworkFactory;
import org.jaudiotagger.audio.flac.metadatablock.MetadataBlockDataPicture;
import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;

/** 下载标签一次解析、一次提交；由 dependencies-patch.js 安装到依赖。 */
public final class MetadataWriter {
  private static void write(File file, Bundle metadata, String picPath, String lyric) throws Exception {
    AudioFile audioFile = AudioFileIO.read(file);
    Tag tag = audioFile.getTagOrCreateAndSetDefault();
    setText(tag, FieldKey.TITLE, metadata.getString("name"));
    setText(tag, FieldKey.ARTIST, metadata.getString("singer"));
    setText(tag, FieldKey.ALBUM, metadata.getString("albumName"));
    if (picPath != null && !picPath.isEmpty()) {
      try {
        Artwork artwork = ArtworkFactory.createArtworkFromFile(new File(picPath));
        if (tag instanceof FlacTag) {
          FlacTag flac = (FlacTag) tag;
          // FlacTag.setField replaces image zero, even when it is a back cover or a booklet.
          if (artwork.getMimeType() == null || artwork.getMimeType().isEmpty()) throw new IOException("Unknown image format");
          MetadataBlockDataPicture front = (MetadataBlockDataPicture) flac.createArtworkField(
              artwork.getBinaryData(), 3, artwork.getMimeType(), artwork.getDescription(), artwork.getWidth(), artwork.getHeight(), 0, 0);
          List<MetadataBlockDataPicture> pictures = flac.getImages();
          int index = 0;
          while (index < pictures.size() && pictures.get(index).getPictureType() != 3) index++;
          if (index == pictures.size()) pictures.add(0, front); else pictures.set(index, front);
        } else {
          tag.setField(artwork);
        }
      } catch (Exception error) {
        Log.w("MetadataWriter", "Unable to embed artwork", error);
      }
    }
    if (lyric != null && !lyric.isEmpty()) {
      try {
        tag.setField(FieldKey.LYRICS, lyric);
      } catch (Exception error) {
        Log.w("MetadataWriter", "Unable to embed lyrics", error);
      }
    }
    audioFile.commit();
  }

  private static void setText(Tag tag, FieldKey key, String text) throws Exception {
    if (text != null && !text.trim().isEmpty()) tag.setField(key, text);
  }

  public static void writeTags(ReactApplicationContext context, String path, Bundle metadata,
                               String picPath, String lyric) throws Exception {
    if (!Utils.isContentUri(path)) {
      MediaFile media = new MediaFile(context, path);
      File original = Utils.parsePathToFile(path).getAbsoluteFile();
      File staged = File.createTempFile(".lx-tags-", "." + Utils.getFileExtension(original.getName()), original.getParentFile());
      try {
        media.copyTo(staged);
        checkSourceSize(staged, metadata);
        write(staged, metadata, picPath, lyric);
        android.system.Os.rename(staged.getPath(), original.getPath()); // Same directory: atomic replacement.
      } finally { staged.delete(); }
      return;
    }
    // A SAF URI has no atomic replace. Publish a complete private copy before opening the destination.
    // A retry after a short write or process death must replay that copy, not parse the partial destination.
    String id = metadata.getString("writeId", "");
    if (!id.matches("[0-9a-fA-F]{32}")) id = UUID.nameUUIDFromBytes(path.getBytes(StandardCharsets.UTF_8)).toString();
    File dir = new File(context.getFilesDir(), "lx-tag-recovery");
    File ready = new File(dir, id + ".ready");
    if (!DownloadTagFile.publish(ready, () -> {
      MediaFile media = new MediaFile(context, path);
      try {
        File staged = media.getTempFile();
        checkSourceSize(staged, metadata);
        write(staged, metadata, picPath, lyric);
        return staged;
      } catch (Exception error) { media.closeFile(); throw error; }
    }, complete -> new MediaFile(context, path).copyFrom(complete))) Log.w("MetadataWriter", "Unable to retire tag recovery copy");
  }

  // Removing a failed download while keeping its file must not orphan the only complete copy.
  public static void restoreTags(ReactApplicationContext context, String path, String writeId) throws IOException {
    if (!Utils.isContentUri(path) || writeId == null || !writeId.matches("[0-9a-fA-F]{32}")) throw new IOException("Invalid tag recovery target");
    File ready = new File(new File(context.getFilesDir(), "lx-tag-recovery"), writeId + ".ready");
    if (ready.isFile() && !DownloadTagFile.replay(ready, file -> new MediaFile(context, path).copyFrom(file))) throw new IOException("Cannot retire tag recovery copy");
  }

  // SAF providers may report an unknown size. The native download receipt still knows the original byte count.
  private static void checkSourceSize(File staged, Bundle metadata) throws IOException {
    Object bytes = metadata.get("sourceBytes");
    if (bytes instanceof Number && ((Number) bytes).longValue() > 0 && staged.length() != ((Number) bytes).longValue()) {
      throw new IOException("Unexpected source size; leaving download unchanged");
    }
  }
}
