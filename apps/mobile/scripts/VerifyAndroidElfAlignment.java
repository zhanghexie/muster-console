import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.HashSet;
import java.util.zip.ZipFile;

class VerifyAndroidElfAlignment {
  private static final int ELF_HEADER_BYTES = 64;
  private static final int PROGRAM_HEADER_BYTES = 56;
  private static final int MAX_PROGRAM_HEADER_END = 1024 * 1024;
  private static final int PAGE_BYTES = 16 * 1024;
  private static final int ELF_MAGIC = 0x464c457f;
  private static final int ELFCLASS64 = 2;
  private static final int ELFDATA2LSB = 1;
  private static final int EV_CURRENT = 1;
  private static final int ET_DYN = 3;
  private static final int PT_LOAD = 1;
  private static final int EM_AARCH64 = 183;
  private static final int EM_X86_64 = 62;

  public static void main(String[] args) {
    try (ZipFile apk = new ZipFile(args[0])) {
      var seen = new HashSet<String>();
      int arm64 = 0;
      int x64 = 0;
      var entries = apk.entries();
      while (entries.hasMoreElements()) {
        var entry = entries.nextElement();
        String name = entry.getName();
        if (entry.isDirectory() || !name.endsWith(".so")) continue;
        int machine;
        if (name.startsWith("lib/arm64-v8a/")) {
          machine = EM_AARCH64;
          arm64++;
        } else if (name.startsWith("lib/x86_64/")) {
          machine = EM_X86_64;
          x64++;
        } else {
          continue;
        }
        if (!seen.add(name)) {
          throw new IllegalArgumentException(name + " is present more than once.");
        }
        try (var stream = apk.getInputStream(entry)) {
          verifyLibrary(stream, entry.getSize(), machine);
        } catch (IllegalArgumentException failure) {
          throw new IllegalArgumentException(name + ": " + failure.getMessage());
        } catch (IOException failure) {
          throw new IllegalArgumentException(name + ": cannot read complete ELF program headers.");
        }
      }
      if (arm64 == 0 || x64 == 0) {
        throw new IllegalArgumentException("Expected ELF libraries for both arm64-v8a and x86_64.");
      }
      System.out.println(arm64 + x64);
    } catch (IllegalArgumentException failure) {
      System.err.println("APK ELF verification: " + failure.getMessage());
      System.exit(1);
    } catch (IOException failure) {
      System.err.println("APK ELF verification: cannot open the APK as a ZIP archive.");
      System.exit(1);
    }
  }

  private static ByteBuffer readExactly(InputStream input, int count) throws IOException {
    byte[] bytes = input.readNBytes(count);
    if (bytes.length != count) throw new EOFException();
    return ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
  }

  private static void verifyLibrary(InputStream input, long fileBytes, int machine) throws IOException {
    ByteBuffer elf = readExactly(input, ELF_HEADER_BYTES);
    if (elf.getInt(0) != ELF_MAGIC || elf.get(4) != ELFCLASS64 || elf.get(5) != ELFDATA2LSB ||
        elf.get(6) != EV_CURRENT || elf.getShort(16) != ET_DYN || elf.getShort(18) != machine ||
        elf.getInt(20) != EV_CURRENT || elf.getShort(52) != ELF_HEADER_BYTES) {
      throw new IllegalArgumentException("expected a little-endian ELF64 shared library for this ABI.");
    }

    long tableOffset = elf.getLong(32);
    int programHeaders = Short.toUnsignedInt(elf.getShort(56));
    int tableBytes = programHeaders * PROGRAM_HEADER_BYTES;
    // Bound the decompressed prefix and stay within the ZIP entry.
    if (elf.getShort(54) != PROGRAM_HEADER_BYTES || programHeaders == 0 || tableOffset < ELF_HEADER_BYTES ||
        tableOffset > Math.min(fileBytes, MAX_PROGRAM_HEADER_END) - tableBytes) {
      throw new IllegalArgumentException("invalid, truncated or oversized ELF program header table.");
    }

    input.skipNBytes(tableOffset - ELF_HEADER_BYTES);
    ByteBuffer table = readExactly(input, tableBytes);
    int loadSegments = 0;
    for (int header = 0; header < tableBytes; header += PROGRAM_HEADER_BYTES) {
      if (table.getInt(header) != PT_LOAD) continue;
      loadSegments++;
      long offset = table.getLong(header + 8);
      long address = table.getLong(header + 16);
      long fileSize = table.getLong(header + 32);
      long memorySize = table.getLong(header + 40);
      long alignment = table.getLong(header + 48);
      if (offset < 0 || fileSize < 0 || offset > fileBytes - fileSize ||
          Long.compareUnsigned(memorySize, fileSize) < 0) {
        throw new IllegalArgumentException("PT_LOAD segment has an invalid or truncated file range.");
      }
      // The advertised alignment must support mapping the file offset at its virtual address.
      if (alignment < PAGE_BYTES || (alignment & (alignment - 1)) != 0 ||
          (offset & (alignment - 1)) != (address & (alignment - 1))) {
        throw new IllegalArgumentException("PT_LOAD segment is incompatible with 16 KiB pages.");
      }
    }
    if (loadSegments == 0) throw new IllegalArgumentException("ELF has no PT_LOAD segments.");
  }
}
