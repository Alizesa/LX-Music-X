package cn.toside.music.mobile.utils;

import java.io.EOFException;
import java.io.IOException;

/** Verify the end sample of a native FLAC stream, without walking frames or fetching artwork. */
final class FlacFrameBounds {
  interface Source { int readAt(long position, byte[] data, int offset, int size) throws IOException; }
  private static final int LIMIT = 256 * 1024;
  private static final int LARGE_FRAME_LIMIT = 512 * 1024; // One selective prefix read, still inside the shared 1 MiB probe budget.
  private static final int TRAILER_LIMIT = 128; // Reuse the existing ID3v1 tail allowance.
  private static final int[] SAMPLE_BITS = {0, 8, 12, -1, 16, 20, 24, 32};

  private static int u24(byte[] data, int p) {
    return ((data[p] & 255) << 16) | ((data[p + 1] & 255) << 8) | (data[p + 2] & 255);
  }

  private static int crc(byte[] data, int start, int end, int width, int polynomial) {
    int value = 0;
    for (int p = start; p < end; p++) {
      value ^= (data[p] & 255) << (width - 8);
      for (int i = 0; i < 8; i++) value = (value << 1) ^ ((value & (1 << (width - 1))) != 0 ? polynomial : 0);
    }
    return value & ((1 << width) - 1);
  }

  private static final class FrameHeader {
    long number;
    int blockSize, body, assignment, depth;

    boolean read(byte[] data, int start, int end, int streamDepth) {
      if (end - start < 9 || (data[start] & 255) != 255 || (data[start + 1] & 254) != 248) return false;
      int code = (data[start + 2] & 255) >>> 4, rate = data[start + 2] & 15;
      assignment = (data[start + 3] & 255) >>> 4;
      depth = SAMPLE_BITS[(data[start + 3] >>> 1) & 7];
      if (depth == 0) depth = streamDepth;
      if (code == 0 || rate == 15 || (data[start + 3] & 1) != 0 || assignment > 10 || depth < 1) return false;
      int p = start + 4, first = data[p++] & 255;
      int count = Integer.numberOfLeadingZeros((~first & 255) << 24);
      if (count == 1 || count > 7 || p + count + 4 > end) return false;
      number = count == 0 ? first : first & (127 >> count);
      for (int i = 1; i < count; i++) {
        int b = data[p++] & 255;
        if ((b & 192) != 128) return false;
        number = (number << 6) | (b & 63);
      }
      if (code == 1) blockSize = 192;
      else if (code <= 5) blockSize = 576 << (code - 2);
      else if (code == 6) blockSize = (data[p++] & 255) + 1;
      else if (code == 7) { blockSize = ((data[p] & 255) << 8) + (data[p + 1] & 255) + 1; p += 2; }
      else blockSize = 256 << (code - 8);
      p += rate == 12 ? 1 : rate == 13 || rate == 14 ? 2 : 0;
      if (p + 3 >= end || crc(data, start, p, 8, 7) != (data[p] & 255)) return false;
      body = p + 1;
      return true;
    }
  }

  // Walk the coded lengths of just the final frame (RFC 9639), without decoding PCM.
  // The cursor is confined to the already-fetched tail and leaves two bytes for its CRC.
  private static final class FrameBits {
    final byte[] data;
    final int limit;
    int pos;

    FrameBits(byte[] data, int start, int end) {
      this.data = data;
      pos = start * 8;
      limit = end * 8;
    }

    void skip(int count) throws EOFException {
      if (count > limit - pos) throw new EOFException();
      pos += count;
    }

    int read(int count) throws EOFException {
      if (count > limit - pos) throw new EOFException();
      int value = 0;
      while (count > 0) {
        int left = 8 - (pos & 7), n = Math.min(left, count);
        value = (value << n) | ((data[pos >>> 3] >>> (left - n)) & ((1 << n) - 1));
        pos += n;
        count -= n;
      }
      return value;
    }

    int unary() throws EOFException {
      int start = pos;
      while (pos < limit) {
        int used = pos & 7, rest = (data[pos >>> 3] << used) & 255;
        if (rest != 0) {
          pos += Integer.numberOfLeadingZeros(rest) - 24 + 1;
          return pos - start - 1;
        }
        pos += 8 - used;
      }
      throw new EOFException();
    }

    boolean residuals(int samples, int order) throws EOFException {
      int method = read(2), partitions = 1 << read(4);
      int perPartition = samples / partitions;
      if (method > 1 || samples % partitions != 0 || perPartition <= order) return false;
      int width = 4 + method;
      for (int i = 0; i < partitions; i++) {
        int n = perPartition - (i == 0 ? order : 0), rice = read(width);
        if (rice == (1 << width) - 1) skip(n * read(5)); // Escape: fixed-width residuals.
        else for (int j = 0; j < n; j++) { unary(); skip(rice); }
      }
      return true;
    }

    boolean subframe(int samples, int depth) throws EOFException {
      int header = read(8), type = header >>> 1;
      if ((header & 128) != 0) return false;
      if ((header & 1) != 0) depth -= unary() + 1;
      if (depth <= 0) return false;
      if (type == 0 || type == 1) { // Constant or verbatim samples.
        skip(depth * (type == 0 ? 1 : samples));
        return true;
      }
      int order;
      if (type >= 8 && type <= 12) order = type - 8; // Fixed predictor.
      else if (type >= 32) order = type - 31; // LPC.
      else return false;
      if (order > samples) return false;
      skip(order * depth); // Warm-up samples.
      if (type >= 32) {
        int precision = read(4) + 1;
        if (precision == 16 || read(5) >= 16) return false; // Negative LPC shifts are forbidden.
        skip(order * precision);
      }
      return residuals(samples, order);
    }
  }

  private static int frameEnd(byte[] tail, int start, int limit, int maxFrame, FrameHeader frame) {
    // The read budget is not a frame-size limit: a complete large frame may already be in the buffer.
    int end = maxFrame == 0 ? limit : Math.min(limit, start + maxFrame);
    FrameBits bits = new FrameBits(tail, frame.body, end - 2);
    try {
      int channels = frame.assignment < 8 ? frame.assignment + 1 : 2;
      for (int i = 0; i < channels; i++) {
        // In left/side, side/right and mid/side stereo the side channel uses one extra bit.
        boolean side = frame.assignment == 9 ? i == 0 : frame.assignment >= 8 && i == 1;
        if (!bits.subframe(frame.blockSize, frame.depth + (side ? 1 : 0))) return -1;
      }
      if (bits.read((-bits.pos) & 7) != 0) return -1; // Zero padding before the byte-aligned CRC16.
      int frameEnd = (bits.pos >>> 3) + 2;
      return crc(tail, start, frameEnd, 16, 0x8005) == 0 ? frameEnd : -1;
    } catch (EOFException truncated) { return -1; }
  }

  // In mapped FLAC, an Ogg packet supplies both frame boundaries without an EOF search.
  static void verifyPacket(byte[] data, int start, int end, FlacStreamInfo info, long granule) throws IOException {
    FrameHeader h = new FrameHeader();
    if (!h.read(data, start, end, info.bitDepth) || frameEnd(data, start, end, 0, h) != end) throw new IOException("incomplete_audio");
    if ((data[start + 1] & 1) != 0 || h.number == 0) {
      if (h.number + h.blockSize != granule) throw new IOException("incomplete_audio");
    } else if (info.maxBlock < 16 || info.minBlock < 16 || info.maxBlock < info.minBlock) {
      throw new IOException("metadata_unavailable");
    } else if (h.number * info.maxBlock + h.blockSize != granule &&
        !(info.minBlock < info.maxBlock && h.number + h.blockSize == granule)) {
      // Old Flake uses sample numbers with the fixed flag. In either interpretation the last position must match.
      throw new IOException("incomplete_audio");
    }
  }

  // ID3v1 has no length/checksum. If its three-byte signature is actually inside an earlier
  // frame, require a CRC-validated frame crossing the signature AND consecutive frames to EOF.
  // Never accept a frame embedded wholly inside a real tag as terminal evidence by itself.
  private static long acrossId3(byte[] data, int tag, int scanFrom, byte strategy, int fixedSize,
                                int depth, int maxFrame, long samples) throws IOException {
    FrameHeader h = new FrameHeader();
    boolean terminal = false;
    for (int p = tag + 3; p <= data.length - 9; p++) {
      if (data[p + 1] == strategy && h.read(data, p, data.length, depth) && frameEnd(data, p, data.length, maxFrame, h) == data.length) { terminal = true; break; }
    }
    if (!terminal) return -1;
    boolean fixed = (strategy & 1) == 0;
    int from = maxFrame == 0 ? 0 : Math.max(0, tag - maxFrame + 1), candidates = 0;
    for (int p = Math.min(scanFrom, tag - 1); p >= from; p--) {
      if (data[p + 1] != strategy || !h.read(data, p, data.length, depth)) continue;
      if (++candidates > 4) throw new IOException("metadata_limit");
      int end = frameEnd(data, p, data.length, maxFrame, h);
      if (end <= tag || end >= data.length) continue;
      while (end < data.length - 1) {
        long next = h.number + (fixed ? 1 : h.blockSize);
        if ((fixed && h.blockSize != fixedSize) || data[end + 1] != strategy || !h.read(data, end, data.length, depth) || h.number != next) break;
        int nextEnd = frameEnd(data, end, data.length, maxFrame, h);
        if (nextEnd < 0) break;
        end = nextEnd;
      }
      long last = (fixed ? h.number * fixedSize : h.number) + h.blockSize;
      if (end == data.length && last > 0 && last <= 0xfffffffffL && (samples == 0 || last == samples)) return last;
    }
    return -1;
  }

  private static int audioEnd(byte[] tail) {
    int p = tail.length - 128;
    return p >= 0 && tail[p] == 'T' && tail[p + 1] == 'A' && tail[p + 2] == 'G' ? p : tail.length;
  }

  private static long little32(byte[] data, int p) {
    return (data[p] & 255L) | ((data[p + 1] & 255L) << 8) | ((data[p + 2] & 255L) << 16) | ((data[p + 3] & 255L) << 24);
  }

  // Read a range ending no later than the current window. Reuse its overlap instead of
  // downloading a tag (which may contain megabytes of artwork) or the same audio twice.
  static byte[] preceding(Source source, byte[] window, long offset, long position, int count) throws IOException {
    byte[] result = new byte[count];
    int missing = (int) Math.min(count, Math.max(0, offset - position));
    if (missing > 0 && source.readAt(position, result, 0, missing) != missing) throw new IOException("incomplete_audio");
    if (missing < count) System.arraycopy(window, (int) (position + missing - offset), result, missing, count - missing);
    return result;
  }

  // APEv2 footer size includes the footer but excludes the optional matching header.
  // Look only at the two fixed-size descriptors, not at strings inside the audio payload.
  private static long beforeApe(Source source, byte[] tail, long base, long first, long end) throws IOException {
    if (end - first < 32) return end;
    byte[] footer = preceding(source, tail, base, end - 32, 32);
    if (little32(footer, 0) != 0x54455041L || little32(footer, 4) != 0x58454741L || little32(footer, 8) != 2000) return end; // APETAGEX
    long size = little32(footer, 12), items = little32(footer, 16), flags = little32(footer, 20);
    if (size < 32 || size > end - first || items > (size - 32) / 11 || (flags & ~0x80000001L) != 0 ||
        little32(footer, 24) != 0 || little32(footer, 28) != 0) return end;
    if ((flags & 0x80000000L) == 0) return end - size;
    if (end - size - first < 32) return end;
    byte[] header = preceding(source, tail, base, end - size - 32, 32);
    for (int i = 0; i < 32; i++) if ((header[i] ^ footer[i]) != (i == 23 ? 0x20 : 0)) return end;
    return end - size - 32;
  }

  private static long beforeId3v24(Source source, byte[] tail, long base, long first, long end) throws IOException {
    if (end - first < 20) return end;
    byte[] footer = preceding(source, tail, base, end - 10, 10);
    if (footer[0] != '3' || footer[1] != 'D' || footer[2] != 'I' || footer[3] != 4 || footer[4] == (byte) 255 ||
        (footer[5] & 31) != 16) return end;
    int size = 0;
    for (int i = 6; i < 10; i++) {
      if (footer[i] < 0) return end;
      size = (size << 7) | footer[i];
    }
    long start = end - 20 - size;
    if (start < first) return end;
    byte[] header = preceding(source, tail, base, start, 10);
    if (header[0] != 'I' || header[1] != 'D' || header[2] != '3') return end;
    for (int i = 3; i < 10; i++) if (header[i] != footer[i]) return end;
    return start;
  }

  static long verify(Source source, byte[] header, long length, long samples) throws IOException {
    if (length < 0) throw new IOException("metadata_unavailable");
    long start = 42;
    int flags = header[4] & 255;
    byte[] block = new byte[4];
    for (int i = 0; (flags & 128) == 0; i++) {
      if (i == 128) throw new IOException("metadata_limit");
      if (start > length - 4 || source.readAt(start, block, 0, 4) != 4) throw new IOException("incomplete_audio");
      flags = block[0] & 255;
      start += 4L + u24(block, 1);
    }
    if (length - start < 9) throw new IOException("incomplete_audio");
    byte[] first = new byte[(int) Math.min(24, length - start)];
    if (source.readAt(start, first, 0, first.length) != first.length) throw new IOException("incomplete_audio");
    int streamDepth = (((header[20] & 1) << 4) | ((header[21] & 255) >>> 4)) + 1;
    FrameHeader frame = new FrameHeader();
    if (!frame.read(first, 0, first.length, streamDepth) || frame.number != 0) throw new IOException("invalid_metadata");
    int fixedSize = frame.blockSize;
    boolean fixed = (first[1] & 1) == 0;
    int minBlock = ((header[8] & 255) << 8) | (header[9] & 255);
    int maxBlock = ((header[10] & 255) << 8) | (header[11] & 255);
    // Old Flake uses sample numbers with the fixed flag. Only allow this fallback with independent STREAMINFO evidence.
    boolean legacy = fixed && minBlock >= 16 && minBlock < maxBlock && samples > 0;
    int maxFrame = u24(header, 15);
    int window = maxFrame > 0 ? Math.min(maxFrame, LIMIT) : LIMIT;
    int size = (int) Math.min(length - start, window + (long) TRAILER_LIMIT);
    byte[] tail = new byte[size];
    if (source.readAt(length - size, tail, 0, size) != size) throw new IOException("incomplete_audio");
    long base = length - size;
    long id3 = base + audioEnd(tail);
    long boundary = id3;
    for (int i = 0; i < 4; i++) {
      long previous = beforeId3v24(source, tail, base, start, boundary);
      previous = beforeApe(source, tail, base, start, previous);
      if (previous == boundary) break;
      boundary = previous;
    }
    boolean sawDamagedFinal = false, unsupportedTrailer = false;
    int checks = 0;
    int scanFrom = size - 9;
    while (true) {
      // ID3v1 has only a three-byte magic. A frame that starts before that magic and
      // ends exactly at physical EOF may legitimately contain it in its sample data.
      boolean ambiguousId3 = id3 < length && boundary == id3 && base + size == length;
      int bound = (int) Math.max(0, boundary - base);
      int parseLimit = ambiguousId3 ? size : bound;
      for (int p = Math.min(scanFrom, bound - 1); p >= 0; p--) {
        if (tail[p] != (byte) 255 || p + 1 >= parseLimit || tail[p + 1] != first[1] || !frame.read(tail, p, parseLimit, streamDepth)) continue;
        long last = (fixed ? frame.number * fixedSize : frame.number) + frame.blockSize;
        if (samples > 0 && last != samples) {
          if (!legacy || frame.number + frame.blockSize != samples) continue;
          last = samples;
        }
        if (last <= 0 || last > 0xfffffffffL) continue;
        if (++checks > 4) throw new IOException("metadata_limit");
        int end = frameEnd(tail, p, parseLimit, maxFrame, frame);
        // Without a declared total, a valid preceding frame plus a partial last frame is not end evidence.
        if ((ambiguousId3 && end == size) || (end >= 0 && end <= bound && bound - end <= (samples == 0 ? 0 : TRAILER_LIMIT))) {
          if (samples == 0 && fixed && minBlock >= 16 && minBlock < maxBlock && frame.number > 0) throw new IOException("metadata_unavailable");
          return last;
        }
        if (samples > 0 && end < 0) sawDamagedFinal = true;
        if (samples > 0 && end >= 0 && end < bound - TRAILER_LIMIT) unsupportedTrailer = true;
      }
      if (ambiguousId3 && (samples != 0 || !fixed || minBlock == maxBlock)) {
        long last = acrossId3(tail, bound, scanFrom, first[1], fixedSize, streamDepth, maxFrame, samples);
        if (last > 0) return last;
      }
      long earlier = Math.max(start, boundary - window - TRAILER_LIMIT);
      if (earlier >= base && base > start && !sawDamagedFinal && !unsupportedTrailer && maxFrame > window) {
        // Only a declared large maximum justifies expanding the scan. Never re-fetch the tail,
        // and do not retry a frame whose complete payload was available but whose CRC failed.
        window = Math.min(maxFrame, LARGE_FRAME_LIMIT);
        earlier = Math.max(start, boundary - window - TRAILER_LIMIT);
      }
      if (earlier >= base) break;
      // Keep physical EOF as an alternate when the newly fetched frame may contain the ID3 magic.
      size = (int) ((ambiguousId3 ? length : boundary) - earlier);
      tail = preceding(source, tail, base, earlier, size);
      scanFrom = (int) Math.min(size - 9L, base - earlier - 1); // Later headers were already checked.
      base = earlier;
    }
    // A window entirely inside a long private trailer proves neither damage nor completeness.
    if (unsupportedTrailer || (base > start && !sawDamagedFinal)) throw new IOException("metadata_limit");
    throw new IOException("incomplete_audio");
  }
}
