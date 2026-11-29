// Dependency read paths still close/discard unconditionally. Writes commit only after the tagger returns.
const metadata = 'react-native-local-media-metadata/android/src/main/java/com/localmediametadata/Metadata.java'
module.exports = [
  ...['writeMetadata(file, metadata, isOverwrite)', 'writePic(file, picPath)', 'writeLyric(file, lyric)'].map(call => [
    metadata,
    `      try {
        File file = mediaFile.getFile(true);
        ${call};
      } catch (Exception e) {
        mediaFile.closeFile();
        ${call.replace('(file,', '(mediaFile.getTempFile(),')};
      }`,
    `      File file = mediaFile.getTempFile();
      ${call};
      mediaFile.commitFile();`,
  ]),
  [
    'react-native-local-media-metadata/android/src/main/java/com/localmediametadata/Metadata.java',
    `public static String readLyricFile(File lrcFile) {
    try {
      FileInputStream fileInputStream = new FileInputStream(lrcFile);
      ByteArrayOutputStream byteArrayOutputStream = new ByteArrayOutputStream();
      byte[] buffer = new byte[1024];
      int bytesRead;
      while ((bytesRead = fileInputStream.read(buffer)) != -1) {
        byteArrayOutputStream.write(buffer, 0, bytesRead);
      }
      fileInputStream.close();
      return Utils.decodeString(byteArrayOutputStream.toByteArray());
    } catch (Exception e) {
      e.printStackTrace();
      return "";
    }
  }`,
    `public static String readLyricFile(File lrcFile) {
    try (FileInputStream fileInputStream = new FileInputStream(lrcFile);
         ByteArrayOutputStream byteArrayOutputStream = new ByteArrayOutputStream()) {
      byte[] buffer = new byte[8 * 1024];
      int bytesRead;
      while ((bytesRead = fileInputStream.read(buffer)) != -1) {
        byteArrayOutputStream.write(buffer, 0, bytesRead);
      }
      return Utils.decodeString(byteArrayOutputStream.toByteArray());
    } catch (Exception e) {
      e.printStackTrace();
      return "";
    }
  }`,
  ],
  [
    'react-native-local-media-metadata/android/src/main/java/com/localmediametadata/Metadata.java',
    `public static String readLyric(ReactApplicationContext context, String filePath, boolean isReadLrcFile) throws Exception {
    MediaFile mediaFile = new MediaFile(context, filePath);
    MediaFile lrcMediaFile = isReadLrcFile ? new MediaFile(context, filePath.substring(0, filePath.lastIndexOf(".")) + ".lrc") : null;
    try {
      File file = mediaFile.getFile(false);
      if (isReadLrcFile && lrcMediaFile.exists()) {
        String lrc = readLyricFile(lrcMediaFile.getFile(false));
        if (!"".equals(lrc)) return lrc;
      }

      org.jaudiotagger.audio.AudioFile audioFile = AudioFileIO.read(file);
      Tag tag = audioFile.getTagOrCreateDefault();
      return tag.getFirst(FieldKey.LYRICS);
    } finally {
      mediaFile.closeFile();
    }
  }`,
    `public static String readLyric(ReactApplicationContext context, String filePath, boolean isReadLrcFile) throws Exception {
    MediaFile mediaFile = new MediaFile(context, filePath);
    MediaFile lrcMediaFile = isReadLrcFile ? new MediaFile(context, filePath.substring(0, filePath.lastIndexOf(".")) + ".lrc") : null;
    try {
      File file = mediaFile.getFile(false);
      if (isReadLrcFile && lrcMediaFile.exists()) {
        String lrc = readLyricFile(lrcMediaFile.getFile(false));
        if (!"".equals(lrc)) return lrc;
      }

      org.jaudiotagger.audio.AudioFile audioFile = AudioFileIO.read(file);
      Tag tag = audioFile.getTagOrCreateDefault();
      return tag.getFirst(FieldKey.LYRICS);
    } finally {
      try {
        mediaFile.closeFile();
      } finally {
        if (lrcMediaFile != null) lrcMediaFile.closeFile();
      }
    }
  }`,
  ],
  [
    'react-native-file-system/android/src/main/java/com/filesystem/FileSystem.java',
    `public static void cp(ReactApplicationContext reactContext, String fromPath, String toPath) throws IOException {
    try (InputStream inputStream = Utils.createInputStream(reactContext, fromPath);
         OutputStream outputStream = Utils.createOutputStream(reactContext, toPath)) {
      byte[] buffer = new byte[1024];
      int length;
      while ((length = inputStream.read(buffer)) > 0) {
        outputStream.write(buffer, 0, length);
      }
    }
  }`,
    `public static void cp(ReactApplicationContext reactContext, String fromPath, String toPath) throws IOException {
    try (InputStream inputStream = Utils.createInputStream(reactContext, fromPath);
         OutputStream outputStream = Utils.createOutputStream(reactContext, toPath)) {
      byte[] buffer = new byte[64 * 1024];
      int length;
      while ((length = inputStream.read(buffer)) > 0) {
        outputStream.write(buffer, 0, length);
      }
    }
  }`,
  ],
]
