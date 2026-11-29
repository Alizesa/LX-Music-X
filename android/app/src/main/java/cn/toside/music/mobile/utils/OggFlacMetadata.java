package cn.toside.music.mobile.utils;

import java.io.IOException;

/** The first Ogg FLAC mapping packet identifies the format; only the final page proves its end granule. */
final class OggFlacMetadata {
  private static final int BOS_SIZE = 28 + 51;
  private static final int MAX_PAGE = 27 + 255 + 255 * 255;
  final FlacStreamInfo format;
  final long samples;

  private OggFlacMetadata(FlacStreamInfo format, long samples) { this.format = format; this.samples = samples; }

  private static int le32(byte[] b, int p) {
    return (b[p] & 255) | ((b[p + 1] & 255) << 8) | ((b[p + 2] & 255) << 16) | (b[p + 3] << 24);
  }

  private static boolean checksum(byte[] data, int p, int end) {
    int crc = 0;
    for (int i = p; i < end; i++) {
      if (i < p + 22 || i >= p + 26) crc ^= (data[i] & 255) << 24;
      for (int bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
    }
    return crc == le32(data, p + 22);
  }

  private static boolean capture(byte[] b, int p) {
    return b[p] == 'O' && b[p + 1] == 'g' && b[p + 2] == 'g' && b[p + 3] == 'S' && b[p + 4] == 0;
  }

  // If the last packet began on the preceding page, validate and reassemble it instead of trusting
  // the EOS granule without seeing a FLAC frame. More than one extra page is outside this probe.
  private static byte[] continuedPacket(FlacFrameBounds.Source source, byte[] tail, long base, int eos, int suffix) throws IOException {
    long end = base + eos;
    int count = (int) Math.min(MAX_PAGE, end - BOS_SIZE);
    byte[] prev = FlacFrameBounds.preceding(source, tail, base, end - count, count);
    for (int p = count - 27; p >= 0; p--) {
      if (!capture(prev, p) || (prev[p + 5] & 254) != 0 || le32(prev, p + 14) != le32(tail, eos + 14) ||
          le32(prev, p + 18) + 1 != le32(tail, eos + 18)) continue;
      int n = prev[p + 26] & 255, body = p + 27 + n;
      if (n == 0 || body > count || (prev[body - 1] & 255) != 255) continue;
      int cursor = body, start = (prev[p + 5] & 1) != 0 ? -1 : body;
      for (int i = p + 27; i < body; i++) {
        cursor += prev[i] & 255;
        if ((prev[i] & 255) < 255) start = cursor;
      }
      if (cursor != count || !checksum(prev, p, count)) continue;
      if (start < 0) throw new IOException("metadata_limit");
      int prefix = count - start;
      byte[] frame = new byte[prefix + tail.length - suffix];
      System.arraycopy(prev, start, frame, 0, prefix);
      System.arraycopy(tail, suffix, frame, prefix, tail.length - suffix);
      return frame;
    }
    throw new IOException("incomplete_audio");
  }

  static OggFlacMetadata read(FlacFrameBounds.Source source, long length) throws IOException {
    byte[] head = new byte[BOS_SIZE + 27];
    int count = source.readAt(0, head, 0, head.length);
    FlacStreamInfo format = count >= BOS_SIZE ? FlacStreamInfo.ogg(head, 0) : null;
    if (format == null) return null; // Not the Ogg FLAC mapping: defer to the platform extractor.
    if (head[5] != 2 || le32(head, 6) != 0 || le32(head, 10) != 0 || le32(head, 18) != 0 || !checksum(head, 0, BOS_SIZE)) throw new IOException("invalid_metadata");
    if (count < head.length || !capture(head, BOS_SIZE)) throw new IOException("incomplete_audio");
    int serial = le32(head, 14);
    // All BOS pages come first in a multiplex. Never report a video or a different audio stream as this track.
    if ((head[BOS_SIZE + 5] & 2) != 0 || le32(head, BOS_SIZE + 14) != serial) return null;
    if (le32(head, BOS_SIZE + 18) != 1 || (head[BOS_SIZE + 5] & 1) != 0) throw new IOException("invalid_metadata");
    if (length < 0) throw new IOException("metadata_unavailable");
    byte[] tail = new byte[(int) Math.min(length - BOS_SIZE, MAX_PAGE)];
    if (source.readAt(length - tail.length, tail, 0, tail.length) != tail.length) throw new IOException("incomplete_audio");
    for (int p = tail.length - 27; p >= 0; p--) {
      if (!capture(tail, p) || (tail[p + 5] & 254) != 4) continue;
      int segments = tail[p + 26] & 255, body = p + 27 + segments;
      if (body > tail.length) continue;
      int end = body, packet = (tail[p + 5] & 1) != 0 ? -1 : body, lastPacket = -1;
      for (int i = p + 27; i < body; i++) {
        end += tail[i] & 255;
        if ((tail[i] & 255) != 255) { lastPacket = packet; packet = end; }
      }
      if (end != tail.length || !checksum(tail, p, end)) continue;
      if (le32(tail, p + 14) != serial) return null; // Chained logical streams need the extractor.
      if (segments == 0) return null; // A separate empty EOS page needs the extractor.
      if ((tail[body - 1] & 255) == 255) throw new IOException("incomplete_audio");
      long samples = ((long) le32(tail, p + 10) << 32) | (le32(tail, p + 6) & 0xffffffffL);
      if (samples <= 0 || samples > 0xfffffffffL || (format.samples != 0 && samples != format.samples)) throw new IOException("incomplete_audio");
      if (lastPacket >= 0) FlacFrameBounds.verifyPacket(tail, lastPacket, end, format, samples);
      else {
        byte[] frame = continuedPacket(source, tail, length - tail.length, p, body);
        FlacFrameBounds.verifyPacket(frame, 0, frame.length, format, samples);
      }
      return new OggFlacMetadata(format, samples);
    }
    throw new IOException("incomplete_audio");
  }
}
