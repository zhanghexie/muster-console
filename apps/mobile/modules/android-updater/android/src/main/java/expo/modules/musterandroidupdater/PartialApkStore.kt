package expo.modules.musterandroidupdater

import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileOutputStream
import java.net.URI

internal data class ApkDownloadIdentity(val versionCode: Int, val sizeBytes: Long, val sha256: String, val url: String) {
  constructor(release: UpdateManifest, url: URI) : this(release.versionCode, release.sizeBytes, release.sha256, url.toASCIIString())
}

internal data class ApkResume(val offset: Long, val etag: String)

// This deliberately accepts only the bounded visible-ASCII subset of the strong
// entity-tag grammar that can be round-tripped in an Android request header.
internal fun strongApkEtag(value: String?): String? = value?.trim()?.takeIf { tag ->
  tag.length in 2..256 && tag.first() == '"' && tag.last() == '"' &&
    (1 until tag.lastIndex).all { index -> tag[index] == '!' || tag[index] in '#'..'~' }
}

/** At most one partial; callers serialize all offer, download, and install work. */
internal class PartialApkStore(private val directory: File) {
  val file = File(directory, "partial.apk")
  private val metadata = File(directory, "partial.meta")
  private val temporary = File(directory, "partial.tmp")

  fun begin(identity: ApkDownloadIdentity): ApkResume? {
    if (!directory.isDirectory && !directory.mkdirs()) throw UpdateRejected("无法创建更新缓存。")
    return resume(identity).also { if (it == null) reset() }
  }

  fun beginFull(identity: ApkDownloadIdentity, etag: String?) {
    // Invalidate the prior ETag before any bytes from a different response can
    // occupy the partial. A process death between these steps cannot mix them.
    reset()
    if (etag != null) recordValidator(identity, etag)
  }

  // A delta can begin with local blocks before its first network response.
  fun recordValidator(identity: ApkDownloadIdentity, etag: String) {
    if (strongApkEtag(etag) != etag) throw UpdateRejected("更新服务返回了无效的安装包标识。")
    try {
      FileOutputStream(temporary).use { output ->
        val data = DataOutputStream(output)
        data.writeInt(1)
        data.writeInt(identity.versionCode)
        data.writeLong(identity.sizeBytes)
        data.writeUTF(identity.sha256)
        data.writeUTF(identity.url)
        data.writeUTF(etag)
        data.flush()
        output.fd.sync()
      }
      if (!temporary.renameTo(metadata)) throw UpdateRejected("无法保存安装包续传状态。")
    } finally { temporary.delete() }
  }

  fun discardIfDifferent(identity: ApkDownloadIdentity?) {
    if (identity == null || resume(identity) == null) discard()
  }

  fun finish(identity: ApkDownloadIdentity, keepPartial: Boolean) {
    if (!keepPartial || resume(identity) == null) discard()
  }

  fun discard() { removeFiles() }

  private fun removeFiles(): Boolean {
    // Try every deletion even when one file was removed by the system or is
    // undeletable. A surviving sidecar alone can never trigger a Range request.
    val sidecar = !metadata.exists() || metadata.delete()
    val bytes = !file.exists() || file.delete()
    val scratch = !temporary.exists() || temporary.delete()
    return sidecar && bytes && scratch
  }

  private fun reset() {
    if (!removeFiles()) throw UpdateRejected("无法清理未完成的下载，请重试。")
  }

  private fun resume(identity: ApkDownloadIdentity): ApkResume? {
    if (!file.isFile || !metadata.isFile || metadata.length() !in 1L..4096L) return null
    val offset = file.length()
    if (offset !in 1L..identity.sizeBytes) return null
    return try {
      DataInputStream(metadata.inputStream().buffered()).use { data ->
        if (data.readInt() != 1) return null
        val saved = ApkDownloadIdentity(data.readInt(), data.readLong(), data.readUTF(), data.readUTF())
        val etag = data.readUTF()
        if (saved != identity || strongApkEtag(etag) != etag || data.read() != -1) null else ApkResume(offset, etag)
      }
    } catch (_: java.io.IOException) { null }
  }
}
