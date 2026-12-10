package expo.modules.musterandroidupdater

import java.io.IOException
import java.net.URI

internal enum class UpdateChannel(val id: String) {
  STABLE("stable"), BETA("beta");

  companion object {
    fun fromId(id: String?): UpdateChannel? = entries.firstOrNull { it.id == id }
  }
}

internal data class ManifestFeed(val channel: UpdateChannel, val url: URI, val githubVersionName: String? = null)
internal data class FeedOffer(val channel: UpdateChannel, val signed: SignedUpdate)

internal class ManifestNotPublished : IOException()

private val betaVersionName = Regex("[0-9]+\\.[0-9]+\\.[0-9]+-beta(?:\\.[1-9][0-9]*)?")

internal fun configuredBetaManifest(stable: URI, beta: String): URI {
  val url = releaseOrigin(beta)
  fun port(uri: URI) = if (uri.port == -1) 443 else uri.port
  if (!url.host.equals(stable.host, ignoreCase = true) || port(url) != port(stable) ||
    url.normalize().path == stable.normalize().path) {
    throw UpdateRejected("正式版和 Beta 更新地址必须在同一站点，并且各自独立。")
  }
  return url
}

internal fun defaultUpdateChannel(versionName: String, betaConfigured: Boolean): UpdateChannel =
  if (betaConfigured && betaVersionName.matches(versionName)) UpdateChannel.BETA else UpdateChannel.STABLE

internal fun requireReleaseInFeed(release: UpdateManifest, feed: UpdateChannel, dualChannel: Boolean) {
  if (!dualChannel) return
  val matches = when (feed) {
    UpdateChannel.STABLE -> '-' !in release.versionName
    UpdateChannel.BETA -> betaVersionName.matches(release.versionName)
  }
  if (!matches) throw UpdateRejected("更新清单的版本与发布渠道不匹配。")
}

internal fun readChannelOffers(feeds: List<ManifestFeed>, fetch: (ManifestFeed) -> SignedUpdate): List<FeedOffer> {
  var unavailable = false
  val offers = feeds.mapNotNull { feed ->
    try { FeedOffer(feed.channel, fetch(feed)) }
    catch (_: ManifestNotPublished) { null }
    catch (_: IOException) { unavailable = true; null }
  }
  if (offers.isEmpty()) {
    throw UpdateRejected(if (unavailable) "无法读取更新文件，请检查网络后重试。" else "所选更新渠道还没有发布版本。")
  }
  return offers
}

internal fun newestChannelOffer(offers: List<FeedOffer>): FeedOffer {
  val candidates = offers.groupBy { it.signed.release.versionCode }
  for (sameVersion in candidates.values) {
    if (sameVersion.map { it.signed.release.sha256 }.distinct().size > 1) {
      throw UpdateRejected("不同更新渠道的同一版本指向不同安装包。")
    }
  }
  return checkNotNull(offers.maxByOrNull { it.signed.release.versionCode })
}
