package cn.toside.music.mobile.utils;

import java.io.IOException;
import java.util.Arrays;

final class FlacFrameBoundsTest {
  private static byte[] hex(String text) {
    byte[] bytes = new byte[text.length() / 2];
    for (int i = 0; i < bytes.length; i++) bytes[i] = (byte) Integer.parseInt(text.substring(i * 2, i * 2 + 2), 16);
    return bytes;
  }

  private static final byte[] QQ_TRAILER = hex("f000ff0f44444048463c360e55fff0");

  private static byte[] append(byte[] bytes, byte[] suffix) {
    byte[] result = Arrays.copyOf(bytes, bytes.length + suffix.length);
    System.arraycopy(suffix, 0, result, bytes.length, suffix.length);
    return result;
  }

  private static long samples(byte[] bytes, long declared) throws Exception {
    return FlacFrameBounds.verify((position, data, offset, count) -> {
      int n = Math.min(bytes.length - (int) position, count);
      if (n <= 0) return -1;
      System.arraycopy(bytes, (int) position, data, offset, n);
      return n;
    }, bytes, bytes.length, declared);
  }

  private static void verify(byte[] bytes, long declared, boolean valid) throws Exception {
    try {
      long last = samples(bytes, declared);
      if (!valid || last != declared) throw new AssertionError("unexpected sample count: " + last);
    } catch (IOException error) { if (valid) throw error; }
  }

  private static void reject(byte[] bytes, long declared, String reason) throws Exception {
    try { samples(bytes, declared); throw new AssertionError("expected " + reason); }
    catch (IOException error) { if (!reason.equals(error.getMessage())) throw error; }
  }

  // A compact single-frame stream: a 16-sample block, 44.1 kHz and possibly inherited bit depth.
  private static byte[] singleFrame(String encoded, int depth) {
    byte[] frame = hex(encoded), info = new byte[42];
    System.arraycopy(hex("664c61438000002200100010"), 0, info, 0, 12);
    int assignment = (frame[3] & 255) >>> 4, channels = assignment < 8 ? assignment + 1 : 2;
    long packed = (44100L << 44) | ((long) (channels - 1) << 41) | ((long) (depth - 1) << 36) | 16;
    for (int i = 25; i >= 18; i--) { info[i] = (byte) packed; packed >>>= 8; }
    return append(info, frame);
  }

  private static void codedFrame(String encoded, int depth) throws Exception {
    byte[] stream = singleFrame(encoded, depth);
    verify(stream, 16, true);
    verify(append(stream, QQ_TRAILER), 16, true);
    verify(append(stream, QQ_TRAILER), 17, false); // STREAMINFO sample count must still match.
    stream[stream.length - 1] ^= 1;
    verify(append(stream, QQ_TRAILER), 16, false);
    // Appending the new remainder restores CRC=0 through EOF, but cannot fix the CRC in the frame.
    verify(append(stream, hex("8005")), 16, false);
  }

  private static void qqTrailerFixture() throws Exception {
    // The real QQ SQ layout for 0027W1wz3eeYtZ. Only metadata headers and the final silence frame are needed.
    int length = 11936718;
    byte[] head = new byte[8466 + 24], tail = new byte[14417 + 128];
    byte[] info = hex("664c6143000000221000100000000f0038510ac442f000418860bf386fbb36eedaad6fbf884e5139bdb0");
    System.arraycopy(hex("030000b4"), 0, head, 42, 4);   // SEEKTABLE
    System.arraycopy(hex("040000dc"), 0, head, 226, 4);  // VORBIS_COMMENT
    System.arraycopy(hex("81001f4c"), 0, head, 450, 4);  // PADDING
    System.arraycopy(hex("fff8c9a8008d"), 0, head, 8466, 6); // First block: 4096 samples.
    byte[] last = append(hex("fff87918d098085f1500000000000093f3"), QQ_TRAILER);
    System.arraycopy(last, 0, tail, tail.length - last.length, last.length);
    int[] read = {0};
    FlacFrameBounds.verify((position, data, offset, count) -> {
      if (position >= 0 && position + count <= head.length) {
        System.arraycopy(head, (int) position, data, offset, count);
      } else if (position >= length - tail.length && position + count <= length) {
        System.arraycopy(tail, (int) position - (length - tail.length), data, offset, count);
      } else throw new AssertionError("read outside existing probe windows");
      read[0] += count;
      return count;
    }, info, length, 4294752);
    if (read[0] > 3 * 4 + 24 + tail.length) throw new AssertionError("extra FLAC probe reads");
  }

  static void crc(byte[] data, int start, int end, int width, int poly) {
    int sum = 0;
    for (int i = start; i < end; i++) {
      sum ^= (data[i] & 255) << (width - 8);
      for (int b = 0; b < 8; b++) sum = (sum << 1) ^ ((sum & (1 << (width - 1))) != 0 ? poly : 0);
    }
    if (width == 16) data[end++] = (byte) (sum >>> 8);
    data[end] = (byte) sum;
  }

  private static void tailVariants() throws Exception {
    byte[] control = singleFrame("fff86908000f300000a64554", 16);
    byte[] id3 = new byte[128]; id3[0] = 'T'; id3[1] = 'A'; id3[2] = 'G';
    verify(append(control, id3), 16, true);
    verify(append(append(control, QQ_TRAILER), id3), 16, true);
    reject(append(Arrays.copyOf(control, control.length - 1), id3), 16, "incomplete_audio");
    // EOF-128 falls inside the PENULTIMATE frame; the whole short final frame follows the apparent tag.
    byte[] penultimate = new byte[170]; // 80 verbatim mono 16-bit samples.
    System.arraycopy(hex("fff86908004f0002"), 0, penultimate, 0, 8);
    byte[] shortFinal = hex("fff86908010f25000000ba85");
    System.arraycopy(id3, 0, penultimate, penultimate.length + shortFinal.length - 128, 3);
    crc(penultimate, 0, 6, 8, 7); crc(penultimate, 0, penultimate.length - 2, 16, 0x8005);
    byte[] pairInfo = Arrays.copyOf(control, 42); pairInfo[9] = pairInfo[11] = 80; pairInfo[25] = 96;
    verify(append(append(pairInfo, penultimate), shortFinal), 96, true);
    penultimate[penultimate.length - 1] ^= 1;
    verify(append(append(pairInfo, penultimate), shortFinal), 96, false);
    // APEv2 header + artwork item + footer, optionally followed by ID3v1. Far larger than the declared frame window.
    control[17] = 12;
    byte[] descriptor = hex("4150455441474558d00700000000010001000000000000800000000000000000");
    byte[] tag = new byte[65536 + 32];
    System.arraycopy(descriptor, 0, tag, 0, 32); tag[23] |= 0x20;
    byte[] item = hex("c5ff000002000000436f76657220417274202846726f6e742900");
    System.arraycopy(item, 0, tag, 32, item.length);
    System.arraycopy(descriptor, 0, tag, 65536, 32);
    for (byte[] tags : new byte[][] {tag, append(tag, id3)}) {
      verify(append(append(control, QQ_TRAILER), tags), 16, true);
      reject(append(Arrays.copyOf(control, control.length - 1), tags), 16, "incomplete_audio");
      if (samples(append(control, tags), 0) != 16) throw new AssertionError("unknown total with tags");
    }
    descriptor[23] = 0;
    System.arraycopy(descriptor, 0, tag, 65536, 32);
    verify(append(control, Arrays.copyOfRange(tag, 32, tag.length)), 16, true); // Footer only.

    // A large appended ID3v2.4 tag has a mirrored footer. Do not infer its length from the extension.
    byte[] id3Header = hex("49443304001000002000"), id3Footer = hex("33444904001000002000");
    byte[] id3v24 = append(append(id3Header, new byte[4096]), id3Footer);
    verify(append(append(control, id3v24), id3), 16, true);
    reject(append(Arrays.copyOf(control, control.length - 1), id3v24), 16, "incomplete_audio");
    id3v24[0] = 0;
    reject(append(control, id3v24), 16, "metadata_limit"); // No matching header; do not trust the claimed skip.

    // A complete 8-channel 96 kHz verbatim frame is 16 bytes larger than the 256 KiB read budget.
    int n = 16384, frameSize = 262160;
    byte[] stream = Arrays.copyOf(hex("664c6143800000224000400004001004001017700ef000004000"), 42);
    byte[] frame = new byte[frameSize];
    System.arraycopy(hex("fff8eb7800a2"), 0, frame, 0, 6);
    for (int c = 0; c < 8; c++) frame[6 + c * (1 + n * 2)] = 2;
    int incidental = frame.length - 128;
    System.arraycopy(id3, 0, frame, incidental, 3); // Literal TAG inside audio samples, not a tag.
    crc(frame, 0, frame.length - 2, 16, 0x8005);
    verify(append(stream, frame), n, true);
    byte[] first = append(stream, frame);
    frame[4] = 1; crc(frame, 0, 5, 8, 7); crc(frame, 0, frame.length - 2, 16, 0x8005);
    verify(append(first, frame), 2 * n, true);
    // A declared large frame outside the ordinary window gets one bounded prefix read.
    byte[] oversized = Arrays.copyOf(first, first.length + n * 2 * 8);
    oversized[8] = oversized[10] = (byte) 128; oversized[12] = oversized[15] = 8; oversized[24] = (byte) 128; oversized[42 + 2] = (byte) 0xfb; crc(oversized, 42, 47, 8, 7);
    Arrays.fill(oversized, 48, oversized.length, (byte) 0);
    for (int c = 0; c < 8; c++) oversized[48 + c * (1 + n * 4)] = 2;
    System.arraycopy(id3, 0, oversized, oversized.length - 128, 3); // Collision even after enlarging the tail window.
    crc(oversized, 42, oversized.length - 2, 16, 0x8005);
    verify(oversized, 2 * n, true);
    // A 32-bit, eight-channel frame exceeds even the selective large-frame budget.
    byte[] beyond = Arrays.copyOf(oversized, oversized.length + n * 4 * 8);
    beyond[12] = beyond[15] = 16; beyond[20] |= 1; beyond[45] = 0x7e;
    crc(beyond, 42, 47, 8, 7); Arrays.fill(beyond, 48, beyond.length, (byte) 0);
    for (int c = 0; c < 8; c++) beyond[48 + c * (1 + n * 8)] = 2;
    crc(beyond, 42, beyond.length - 2, 16, 0x8005);
    reject(beyond, 2 * n, "metadata_limit");

    byte[] two = append(singleFrame("fff86908000f300000004680", 16), hex("fff86908010f25000000ba85"));
    if (samples(two, 0) != 32) throw new AssertionError("missing STREAMINFO total did not use the last frame");
    reject(Arrays.copyOf(two, two.length - 1), 0, "incomplete_audio");
    // Flake 0.11 (IETF subset/27): fixed flag, but variable block lengths and a sample number in the final header.
    byte[] flake = Arrays.copyOf(hex("664c61438000002202401200000000004a500ac442f000114a22"), 42);
    byte[] firstHeader = hex("fff859180000"); crc(firstHeader, 0, 5, 8, 7);
    flake = append(append(flake, Arrays.copyOf(firstHeader, 24)), hex("fff87918f493a8801021110000000000009c14"));
    verify(flake, 1133090, true);
    flake[8] = flake[10]; flake[9] = flake[11];
    reject(flake, 1133090, "incomplete_audio"); // Modern fixed streams cannot use sample numbers.
  }

  static void run() throws Exception {
    qqTrailerFixture();
    tailVariants();
    // Verbatim + wasted bits (left/side); fixed predictor + partitioned Rice/escape (side/right).
    codedFrame("fff86982000fbc038002081840a18388122858c1a3878000401c0b", 8);
    codedFrame("fff86998000f990000010a00000000820001a6f8c14c14c04731", 16);
    // LPC + Rice2/zero-width escape (mid/side; depth from STREAMINFO); 32-bit with a 33-bit side channel.
    codedFrame("fff869a0000f294000001300a228a6e85df000a00004b688", 20);
    codedFrame("fff8698e000f460000000020000000000f80f972", 32);
    // Each buffer has a correct CRC at EOF, but no structurally valid final frame.
    verify(singleFrame("fff86908000f3002000746ba", 16), 16, false); // Verbatim payload too short.
    verify(singleFrame("fff86908000f30100000004191", 16), 16, false); // Missing Rice unary terminator.
    verify(singleFrame("fff86908000f3010803fffc0933a", 16), 16, false); // Reserved residual method.
    verify(singleFrame("fff86982000fbc038002081840a18388122858c1a3878000419c0e", 8), 16, false); // Nonzero padding bit.
    reject(singleFrame("fff86908000f30120000100210842108421084210877a5", 16), 16, "incomplete_audio"); // Predictor order equals partition size.
    reject(singleFrame("fff86908000f3040000008000fffe01df4", 16), 16, "incomplete_audio"); // Negative LPC shift with otherwise valid residuals and CRC.
    // Two complete 16-sample mono constant subframes, fixed-frame and variable-sample numbering.
    for (String encoded : new String[] {"fff86908000f300000004680fff86908010f25000000ba85", "fff96908000f5200000068f1fff96908100f05000000c4fb"}) {
      byte[] frames = hex(encoded);
      byte[] bytes = new byte[42 + frames.length];
      bytes[4] = (byte) 128;
      System.arraycopy(frames, 0, bytes, 42, frames.length);
      verify(bytes, 32, true);
      verify(Arrays.copyOf(bytes, 42), 32, false);
      verify(Arrays.copyOf(bytes, 42 + frames.length / 2), 32, false);
      verify(Arrays.copyOf(bytes, bytes.length - 1), 32, false);
      byte[] tagged = Arrays.copyOf(bytes, bytes.length + 128);
      tagged[bytes.length] = 'T'; tagged[bytes.length + 1] = 'A'; tagged[bytes.length + 2] = 'G';
      verify(tagged, 32, true);
      verify(append(bytes, new byte[128]), 32, true);
      verify(append(bytes, new byte[129]), 32, false); // Do not extend the bounded trailer search.
      verify(append(Arrays.copyOf(bytes, bytes.length - 1), QQ_TRAILER), 32, false);
      bytes[bytes.length - 1] ^= 1;
      verify(bytes, 32, false);
    }
    byte[] padded = new byte[65536]; padded[42] = (byte) 129;
    int padding = padded.length - 46;
    padded[44] = (byte) (padding >>> 8); padded[45] = (byte) padding;
    verify(padded, 32, false);
  }
}
