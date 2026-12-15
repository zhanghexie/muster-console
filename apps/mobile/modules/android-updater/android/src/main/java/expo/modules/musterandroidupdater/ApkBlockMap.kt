package expo.modules.musterandroidupdater

import java.io.DataInputStream
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.security.MessageDigest

private const val PAGE_BYTES = 16 * 1024
private const val MAX_BLOCKS = 384
private const val MAX_RANGES = 24

internal data class ApkBlockHash(val high: Long, val low: Long)
internal data class ApkBlockMap(val blockBytes: Int, val hashes: List<ApkBlockHash>)

// Offsets are in the target APK. A null source means fetch this range over HTTPS.
internal data class ApkSpan(val start: Long, val endExclusive: Long, val source: Long?) {
  val length get() = endExclusive - start
}

internal data class ApkDelta(val spans: List<ApkSpan>, val downloadBytes: Long)

internal fun parseApkBlockMap(sizeBytes: Long, blockBytes: Long, bytes: ByteArray): ApkBlockMap? {
  if (blockBytes !in PAGE_BYTES.toLong()..2L * 1024 * 1024 || blockBytes % PAGE_BYTES != 0L) return null
  val count = (sizeBytes / blockBytes).toInt()
  if (count !in 1..MAX_BLOCKS || bytes.size != count * 16) return null
  val input = ByteBuffer.wrap(bytes)
  return ApkBlockMap(blockBytes.toInt(), List(count) { ApkBlockHash(input.long, input.long) })
}

// Match at any 16 KiB boundary, including when a changed DEX shifts all native
// libraries. Slide a window of page digests instead of rehashing overlapping APK
// bytes. Block IDs are only reuse hints; the final signed SHA-256 is mandatory.
private fun findBlocks(file: File, map: ApkBlockMap, check: () -> Unit): Map<ApkBlockHash, Long> {
  val wanted = map.hashes.toHashSet()
  val matches = mutableMapOf<ApkBlockHash, Long>()
  val digest = MessageDigest.getInstance("SHA-256")
  val page = ByteArray(PAGE_BYTES)
  val window = ByteArray(map.blockBytes / PAGE_BYTES * 32)
  val hash = ByteArray(32)
  val words = ByteBuffer.wrap(hash)
  DataInputStream(file.inputStream().buffered(65_536)).use { input ->
    val length = file.length()
    if (length !in map.blockBytes.toLong()..MAX_APK_BYTES) return emptyMap()
    var end = 0L
    var cursor = 0
    while (end + PAGE_BYTES <= length && wanted.isNotEmpty()) {
      check()
      input.readFully(page)
      end += PAGE_BYTES
      digest.update(page)
      digest.digest(window, cursor, 32)
      cursor = (cursor + 32) % window.size
      if (end < map.blockBytes) continue
      digest.update(window, cursor, window.size - cursor)
      digest.update(window, 0, cursor)
      digest.digest(hash, 0, 32)
      val key = ApkBlockHash(words.getLong(0), words.getLong(8))
      if (wanted.remove(key)) matches[key] = end - map.blockBytes
    }
  }
  return matches
}

internal fun planApkDelta(installed: File, release: UpdateManifest, offset: Long, check: () -> Unit): ApkDelta? {
  val map = release.blockMap ?: return null
  if (offset >= map.hashes.size.toLong() * map.blockBytes) return null
  val matches = try { findBlocks(installed, map, check) }
    catch (_: IOException) { return null }
    catch (_: SecurityException) { return null }
  if (matches.isEmpty()) return null
  val spans = mutableListOf<ApkSpan>()
  var next = offset
  for ((index, hash) in map.hashes.withIndex()) {
    val source = matches[hash] ?: continue
    val start = index.toLong() * map.blockBytes
    val end = start + map.blockBytes
    if (end <= next) continue
    if (start > next) spans.add(ApkSpan(next, start, null))
    val from = maxOf(start, next)
    val local = source + (from - start)
    val last = spans.lastOrNull()
    if (last?.source != null && last.source + last.length == local) {
      spans[spans.lastIndex] = last.copy(endExclusive = end)
    } else {
      spans.add(ApkSpan(from, end, local))
    }
    next = end
  }
  if (next < release.sizeBytes) spans.add(ApkSpan(next, release.sizeBytes, null))
  val remote = spans.filter { it.source == null }
  val bytes = remote.sumOf { it.length }
  // Avoid turning a nearly full download into dozens of redirects and requests.
  if (remote.size > MAX_RANGES || bytes * 10 > (release.sizeBytes - offset) * 9) return null
  return ApkDelta(spans, bytes)
}
