package cn.toside.music.mobile.utils;

/** The same STREAMINFO block is carried by native FLAC, MP4 dfLa, and the Ogg FLAC identification packet. */
final class FlacStreamInfo {
  final int sampleRate, bitDepth, minBlock, maxBlock;
  final long samples;

  private FlacStreamInfo(long packed, int minBlock, int maxBlock) {
    this.minBlock = minBlock;
    this.maxBlock = maxBlock;
    sampleRate = (int) (packed >>> 44);
    bitDepth = (int) ((packed >>> 36) & 31) + 1;
    samples = packed & 0xfffffffffL;
  }

  static FlacStreamInfo block(byte[] d, int p) {
    if (p < 0 || p > d.length - 38 || (d[p] & 127) != 0 || d[p + 1] != 0 || d[p + 2] != 0 || d[p + 3] != 34) return null;
    long packed = 0;
    for (int i = p + 14; i < p + 22; i++) packed = (packed << 8) | (d[i] & 255L);
    int min = ((d[p + 4] & 255) << 8) | (d[p + 5] & 255), max = ((d[p + 6] & 255) << 8) | (d[p + 7] & 255);
    FlacStreamInfo info = new FlacStreamInfo(packed, min, max);
    return info.sampleRate > 0 && info.bitDepth >= 4 ? info : null;
  }

  static FlacStreamInfo ogg(byte[] d, int p) {
    if (p < 0 || p > d.length - 28 || d[p] != 'O' || d[p + 1] != 'g' || d[p + 2] != 'g' || d[p + 3] != 'S' ||
        d[p + 4] != 0 || (d[p + 5] & 3) != 2 || d[p + 26] != 1 || d[p + 27] != 51) return null;
    int q = p + 28;
    if (q > d.length - 51 || d[q] != 127 || d[q + 1] != 'F' || d[q + 2] != 'L' || d[q + 3] != 'A' || d[q + 4] != 'C' ||
        d[q + 5] != 1 || d[q + 6] != 0 || d[q + 9] != 'f' || d[q + 10] != 'L' || d[q + 11] != 'a' || d[q + 12] != 'C') return null;
    return block(d, q + 13);
  }
}
