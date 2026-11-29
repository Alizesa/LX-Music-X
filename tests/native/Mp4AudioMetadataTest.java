package cn.toside.music.mobile.utils;

import java.io.ByteArrayOutputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;

/** Standalone fixtures, compiled and executed by the Node test runner in CI only. */
public final class Mp4AudioMetadataTest {
  private static final int BLOCK = 65536;
  private static final long MEDIA_SIZE = 32L * 1024 * 1024;

  private static final class Source implements Mp4AudioMetadata.Source {
    final LinkedHashMap<Long, byte[]> parts = new LinkedHashMap<>();
    final LinkedHashMap<Long, Boolean> blocks = new LinkedHashMap<>();
    long length;
    int transferred;
    boolean cancelled;

    Source add(byte[] data) { parts.put(length, data); length += data.length; return this; }
    Source gap(long size) { length += size; return this; }

    @Override public int readAt(long position, byte[] buffer, int offset, int size) throws IOException {
      if (cancelled) throw new IOException("cancelled");
      if (position < 0 || position >= length) return -1;
      int count = (int) Math.min(size, length - position);
      for (long block = position / BLOCK * BLOCK; block < position + count; block += BLOCK) {
        if (!blocks.containsKey(block)) {
          blocks.put(block, true);
          transferred += (int) Math.min(BLOCK, length - block);
          if (transferred > 1024 * 1024) throw new IOException("byte_limit");
          if (blocks.size() > 4) blocks.remove(blocks.keySet().iterator().next());
        }
      }
      for (Map.Entry<Long, byte[]> part : parts.entrySet()) {
        long start = Math.max(position, part.getKey());
        long end = Math.min(position + count, part.getKey() + part.getValue().length);
        if (end > start) System.arraycopy(part.getValue(), (int) (start - part.getKey()),
            buffer, offset + (int) (start - position), (int) (end - start));
      }
      return count;
    }
  }

  private static byte[] ints(int... values) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    DataOutputStream data = new DataOutputStream(out);
    for (int value : values) data.writeInt(value);
    return out.toByteArray();
  }

  private static byte[] join(byte[]... parts) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    for (byte[] part : parts) out.write(part);
    return out.toByteArray();
  }

  private static int type(String value) {
    return (value.charAt(0) << 24) | (value.charAt(1) << 16) | (value.charAt(2) << 8) | value.charAt(3);
  }

  private static byte[] box(String name, byte[]... parts) throws IOException {
    byte[] data = join(parts);
    return join(ints(data.length + 8, type(name)), data);
  }

  private static byte[] track(String codec, boolean version1, int seconds, int sampleSeconds) throws IOException {
    return track(codec, version1, seconds, sampleSeconds, false);
  }

  private static byte[] track(String codec, boolean version1, int seconds, int sampleSeconds, boolean variable) throws IOException {
    byte[] timing = sampleSeconds == 0 ? ints(0, 0) : ints(0, 1, sampleSeconds, 48000);
    return track(codec, version1, seconds, sampleSeconds, variable, timing);
  }

  private static byte[] track(String codec, boolean version1, int seconds, int sampleSeconds, boolean variable, byte[] timing) throws IOException {
    return track(codec, version1, seconds, sampleSeconds, variable, timing, new byte[0]);
  }

  private static byte[] track(String codec, boolean version1, int seconds, int sampleSeconds, boolean variable, byte[] timing, byte[] config) throws IOException {
    long duration = seconds < 0 ? -1L : seconds * 48000L;
    byte[] mdhd = version1 ? ints(0x01000000, 0, 0, 0, 0, 48000, (int) (duration >>> 32), (int) duration, 0)
        : ints(0, 0, 0, 48000, (int) duration, 0);
    byte[] esds = box("esds", ints(0), new byte[] {3, 18, 0, 1, 0, 4, 13, 0x40, 0x15, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0});
    int[] sizes = new int[variable ? 3 + sampleSeconds : 3];
    sizes[1] = variable ? 0 : 16000;
    sizes[2] = sampleSeconds;
    for (int index = 3; index < sizes.length; index++) sizes[index] = 16000;
    byte[] entry = box(codec, new byte[28], codec.equals("mp4a") ? esds : config);
    return box("trak", box("mdia", box("mdhd", mdhd),
        box("hdlr", ints(0, 0, type(codec.equals("avc1") ? "vide" : "soun"))),
        box("minf", box("stbl", box("stsd", ints(0, 1), entry),
            box("stts", timing), box("stsz", ints(sizes))))));
  }

  private static Source file(boolean tail, boolean version1, boolean video, String codec) throws IOException {
    byte[] movie = box("moov", track(codec, version1, 280, 280),
        video ? track("avc1", false, 280, 280) : new byte[0]);
    Source source = new Source().add(box("ftyp", ints(type("M4A "), 0, type("isom"))));
    if (!tail) source.add(movie);
    source.add(ints((int) MEDIA_SIZE, type("mdat"))).gap(MEDIA_SIZE - 8);
    if (tail) source.add(movie);
    return source;
  }

  private static Mp4AudioMetadata.Info read(Source source) throws IOException {
    return Mp4AudioMetadata.read(source, source.length);
  }

  private static void check(boolean value, String message) {
    if (!value) throw new AssertionError(message);
  }

  private static void invalid(Source source, String reason) throws IOException {
    try { read(source); throw new AssertionError("accepted invalid metadata: " + reason); }
    catch (Mp4AudioMetadata.InvalidMetadata error) { check(reason.equals(error.getMessage()), error.toString()); }
  }

  private static byte[] streamInfo(int rate, int depth, long samples) {
    byte[] b = new byte[38]; b[0] = (byte) 128; b[3] = 34; b[4] = 16; b[6] = 16; // 4096-sample blocks
    long packed = ((long) rate << 44) | (1L << 41) | ((long) (depth - 1) << 36) | samples;
    for (int i = 21; i >= 14; i--) { b[i] = (byte) packed; packed >>>= 8; }
    return b;
  }

  private static byte[] page(int flags, long granule, int serial, int seq, byte[] packet) {
    byte[] data = new byte[28 + packet.length];
    System.arraycopy("OggS".getBytes(StandardCharsets.US_ASCII), 0, data, 0, 4);
    data[5] = (byte) flags;
    for (int i = 0; i < 8; i++) data[6 + i] = (byte) (granule >>> (8 * i));
    data[14] = (byte) serial; data[18] = (byte) seq; data[26] = 1; data[27] = (byte) packet.length;
    System.arraycopy(packet, 0, data, 28, packet.length);
    int sum = 0;
    for (byte value : data) {
      sum ^= (value & 255) << 24;
      for (int j = 0; j < 8; j++) sum = (sum << 1) ^ (sum < 0 ? 0x04c11db7 : 0);
    }
    for (int i = 0; i < 4; i++) data[22 + i] = (byte) (sum >>> (8 * i));
    return data;
  }

  private static OggFlacMetadata ogg(byte[]... pages) throws IOException {
    Source src = new Source(); for (byte[] page : pages) src.add(page);
    return OggFlacMetadata.read(src::readAt, src.length);
  }

  private static void flacContainers() throws Exception {
    for (int[] pair : new int[][] {{44100, 16}, {96000, 24}}) {
      int rate = pair[0], depth = pair[1], samples = rate * 97;
      byte[] info = streamInfo(rate, depth, samples);
      byte[] mp4Track = track("fLaC", false, 97, 97, false, ints(0, 1, 97, 48000), box("dfLa", ints(0), info));
      Mp4AudioMetadata.Info mp4 = read(new Source().add(box("moov", mp4Track)).add(ints((int) MEDIA_SIZE, type("mdat"))).gap(MEDIA_SIZE - 8));
      check(mp4.durationMs == 97000 && mp4.flac.sampleRate == rate && mp4.flac.bitDepth == depth, "dfLa STREAMINFO was not propagated");
      byte[] mapping = {127,'F','L','A','C',1,0,0,1,'f','L','a','C'};
      info = streamInfo(rate, depth, 16); info[4] = info[6] = 0; info[5] = info[7] = 16;
      info[0] = 0; // Vorbis comment follows in the next Ogg packet.
      byte[] bos = page(2, 0, 1, 0, join(mapping, info));
      byte[] tags = page(0, 0, 1, 1, new byte[] {(byte) 132,0,0,8,0,0,0,0,0,0,0,0});
      byte[] frame = new byte[7 + 2 * (1 + depth / 8) + 2]; // Constant stereo with inherited rate/depth.
      frame[0] = (byte) 255; frame[1] = (byte) 248; frame[2] = 0x60; frame[3] = 0x10; frame[5] = 15;
      FlacFrameBoundsTest.crc(frame, 0, 6, 8, 7); FlacFrameBoundsTest.crc(frame, 0, frame.length - 2, 16, 0x8005);
      byte[] eos = page(4, 16, 1, 2, frame);
      OggFlacMetadata result = ogg(bos, tags, eos);
      check(result.format.sampleRate == rate && result.format.bitDepth == depth && result.samples == 16, "Ogg mapping or granule");
      check(ogg(bos, page(2, 0, 2, 0, new byte[51]), eos) == null, "multiplex classified as pure FLAC");
      check(ogg(bos, tags, page(4, samples, 2, 2, new byte[22])) == null, "chained stream used first resolution");
      for (byte[] bad : new byte[][] {page(4, 15, 1, 2, frame), page(4, 16, 1, 2, new byte[22]), java.util.Arrays.copyOf(eos, eos.length - 1)}) {
        try { ogg(bos, tags, bad); throw new AssertionError("invalid Ogg EOS accepted"); }
        catch (IOException error) { check("incomplete_audio".equals(error.getMessage()), error.toString()); }
      }
      byte[] unknownInfo = streamInfo(rate, depth, 0); unknownInfo[0] = 0; unknownInfo[4] = unknownInfo[6] = 0; unknownInfo[5] = unknownInfo[7] = 64;
      byte[] unknown = page(2, 0, 1, 0, join(mapping, unknownInfo));
      byte[] split = new byte[7 + 2 * (1 + 64 * (depth / 8)) + 2];
      System.arraycopy(frame, 0, split, 0, 6); split[5] = 63;
      split[7] = split[8 + 64 * (depth / 8)] = 2; // Two verbatim subframes; packet spans two pages.
      FlacFrameBoundsTest.crc(split, 0, 6, 8, 7); FlacFrameBoundsTest.crc(split, 0, split.length - 2, 16, 0x8005);
      byte[] prefix = page(0, -1, 1, 2, java.util.Arrays.copyOf(split, 255));
      byte[] suffix = java.util.Arrays.copyOfRange(split, 255, split.length);
      check(ogg(unknown, tags, prefix, page(5, 64, 1, 3, suffix)).samples == 64, "continued Ogg FLAC with unknown input count");
      byte[] wrongCrc = suffix.clone(); wrongCrc[wrongCrc.length - 1] ^= 1;
      for (byte[] bad : new byte[][] {page(5, 65, 1, 3, suffix), page(5, 64, 1, 4, suffix), page(5, 64, 1, 3, wrongCrc)}) {
        try { ogg(unknown, tags, prefix, bad); throw new AssertionError("accepted uncorroborated continued packet"); }
        catch (IOException error) { check("incomplete_audio".equals(error.getMessage()), error.toString()); }
      }
      eos[eos.length - 1] ^= 1;
      try { ogg(bos, tags, eos); throw new AssertionError("bad Ogg CRC accepted"); }
      catch (IOException error) { check("incomplete_audio".equals(error.getMessage()), error.toString()); }
    }
  }

  public static void main(String[] args) throws Exception {
    for (boolean tail : new boolean[] {false, true}) {
      for (boolean version1 : new boolean[] {false, true}) {
        Source source = file(tail, version1, false, "mp4a");
        Mp4AudioMetadata.Info info = read(source);
        check(info != null && info.mime.equals("audio/mp4a-latm") && info.durationMs == 280000 && info.bitRate == 128000 && !info.hasVideo,
            "AAC duration, front/tail moov, mdhd v0/v1");
        check(source.transferred <= 3 * BLOCK, "media payload scanned");
      }
    }
    check(read(file(true, false, true, "mp4a")).hasVideo, "video track after audio was missed");
    check(read(file(true, false, false, "alac")).mime.equals("audio/alac"), "ALAC mislabeled as AAC");
    check(read(file(true, false, false, "fLaC")).mime.equals("audio/flac"), "MP4 FLAC mislabeled");
    check(read(file(true, false, false, "enca")) == null, "encrypted audio accepted");
    Source shortAudio = new Source().add(box("ftyp", ints(0, 0))).add(box("moov", track("mp4a", false, 280, 30)))
        .add(ints(480008, type("mdat"))).gap(480000);
    check(read(shortAudio).durationMs == 30000, "full-length mdhd hid a short sample table");
    for (boolean version1 : new boolean[] {false, true}) {
      for (boolean variable : new boolean[] {false, true}) {
        for (int seconds : new int[] {-1, 280}) {
          Source empty = new Source().add(box("moov", track("mp4a", version1, seconds, 0, variable)))
              .add(box("mdat", new byte[8]));
          check(read(empty) == null, "empty sample tables accepted, mdhd v" + (version1 ? 1 : 0) + ", variable sizes " + variable);
        }
      }
      for (int seconds : new int[] {0, -1}) {
        Source noDuration = new Source().add(box("moov", track("mp4a", version1, seconds, 280)))
            .add(ints((int) MEDIA_SIZE, type("mdat"))).gap(MEDIA_SIZE - 8);
        check(read(noDuration) == null, "zero/unknown mdhd duration accepted, version " + (version1 ? 1 : 0));
      }
    }
    for (byte[] timing : new byte[][] {ints(0, 1, 0, 48000), ints(0, 1, 280, 0)}) {
      Source invalidTiming = new Source().add(box("moov", track("mp4a", false, 280, 280, false, timing)))
          .add(ints((int) MEDIA_SIZE, type("mdat"))).gap(MEDIA_SIZE - 8);
      invalid(invalidTiming, "invalid_metadata");
    }
    Source fragment = new Source().add(box("moov", track("mp4a", false, 280, 280), box("mvex")))
        .add(box("mdat", new byte[8]));
    check(read(fragment) == null, "fragmented MP4 used incomplete sample table");
    check(Mp4AudioMetadata.read(file(true, false, false, "mp4a"), -1) == null, "unknown length accepted");
    invalid(new Source().add(ints(7, type("moov"))), "invalid_metadata");
    invalid(new Source().add(ints(100, type("moov"))), "invalid_metadata");
    invalid(new Source().add(ints(1, type("mdat"), -1, -1)), "invalid_metadata");
    Source excessive = new Source();
    for (int i = 0; i < 513; i++) excessive.add(box("free"));
    invalid(excessive, "metadata_limit");
    Source huge = new Source().add(box("ftyp", ints(0, 0)))
        .add(ints(1, type("mdat"), 1, 0)).gap(0x100000000L - 16)
        .add(box("moov", track("mp4a", true, 280, 280)));
    check(read(huge).durationMs == 280000 && huge.transferred <= 3 * BLOCK, "64-bit box offsets");
    Source artwork = new Source().add(box("ftyp", ints(0, 0)));
    byte[] audio = track("mp4a", false, 280, 280);
    artwork.add(ints((int) MEDIA_SIZE + audio.length + 8, type("moov")))
        .add(ints((int) MEDIA_SIZE, type("udta"))).gap(MEDIA_SIZE - 8).add(audio).add(ints(4480008, type("mdat"))).gap(4480000);
    check(read(artwork).durationMs == 280000 && artwork.transferred <= 3 * BLOCK, "cover art scanned");
    Source zero = new Source().add(box("moov", track("mp4a", false, 280, 280)))
        .add(ints(0, type("mdat"))).gap(MEDIA_SIZE);
    check(read(zero).durationMs == 280000, "zero-sized final mdat");
    Source variable = new Source().add(box("moov", track("mp4a", false, 280, 280, true)))
        .add(ints((int) MEDIA_SIZE, type("mdat"))).gap(MEDIA_SIZE - 8);
    check(read(variable).bitRate == 128000 && variable.transferred <= 3 * BLOCK, "variable sample sizes");
    invalid(new Source().add(box("moov", track("mp4a", false, 280, 280))).add(box("mdat", new byte[8])), "invalid_metadata");
    byte[] mismatch = track("mp4a", false, 280, 280);
    mismatch[mismatch.length - 1] = 0x17;
    invalid(new Source().add(box("moov", mismatch)).add(ints((int) MEDIA_SIZE, type("mdat"))).gap(MEDIA_SIZE - 8), "invalid_metadata");
    Source cancelled = file(true, false, false, "mp4a");
    cancelled.cancelled = true;
    try { read(cancelled); throw new AssertionError("cancellation swallowed"); }
    catch (IOException error) { check(error.getMessage().equals("cancelled"), error.toString()); }
    Source tagged = new Source().add(box("moov", track("mp4a", false, 97, 97),
        box("udta", box("meta", ints(0), box("ilst",
          box("\u00a9nam", box("data", ints(1, 0), "Song (OP ver.1.2)".getBytes(StandardCharsets.UTF_8))),
          box("\u00a9ART", box("data", ints(2, 0), "Artist".getBytes(StandardCharsets.UTF_16BE))),
          box("\u00a9alb", box("data", ints(1, 0), "Album".getBytes(StandardCharsets.UTF_8))),
          box("covr", box("data", ints(13, 0), new byte[262144])))))))
        .add(ints((int) MEDIA_SIZE, type("mdat"))).gap(MEDIA_SIZE - 8);
    Mp4AudioMetadata.Info tags = read(tagged);
    check(tags.durationMs == 97000 && "Song (OP ver.1.2)".equals(tags.title) &&
        "Artist".equals(tags.artist) && "Album".equals(tags.album), "text metadata");
    check(tagged.transferred <= 3 * BLOCK, "embedded artwork scanned while reading text tags");
    Mp4AudioMetadata.Info unavailableTags = Mp4AudioMetadata.read(tagged, tagged.length, (position, buffer, offset, size) -> {
      throw new IOException("metadata_not_cached");
    });
    check(unavailableTags.durationMs == 97000 && unavailableTags.title == null,
        "uncached diagnostic tags invalidated valid audio");
    Source brokenTags = new Source().add(box("moov", track("mp4a", false, 97, 97), box("udta", new byte[4])))
        .add(ints((int) MEDIA_SIZE, type("mdat"))).gap(MEDIA_SIZE - 8);
    check(read(brokenTags).durationMs == 97000, "malformed diagnostic tags invalidated valid audio");
    com.localmediametadata.DownloadTagFileTest.run();
    flacContainers();
    FlacFrameBoundsTest.run();
    com.guichaguri.trackplayer.service.player.CachedAudioFileTest.run();
    System.out.println("Audio fixtures passed");
  }
}
