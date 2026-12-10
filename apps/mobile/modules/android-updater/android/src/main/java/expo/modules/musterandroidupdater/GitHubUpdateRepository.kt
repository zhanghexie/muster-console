package expo.modules.musterandroidupdater

import org.json.JSONArray
import java.net.URI

private const val GITHUB_MANIFEST_ASSET = "android-update.jws"
private const val RELEASES_PER_PAGE = 30
private val REPOSITORY = Regex("[A-Za-z0-9-]{1,39}/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}")
private val RELEASE_TAG = Regex("v((?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)(-beta\\.[1-9][0-9]*)?)")

internal class GitHubUpdateRepository(private val repository: String) {
  init {
    if (!REPOSITORY.matches(repository)) throw UpdateRejected("GitHub 更新仓库配置无效。")
  }

  fun feeds(channel: UpdateChannel, readPage: (URI) -> String): List<ManifestFeed> {
    val wanted = if (channel == UpdateChannel.BETA) setOf(UpdateChannel.STABLE, UpdateChannel.BETA) else setOf(UpdateChannel.STABLE)
    val found = linkedMapOf<UpdateChannel, ManifestFeed>()
    var page = 1
    while (found.size < wanted.size) {
      val raw = readPage(URI("https://api.github.com/repos/$repository/releases?per_page=$RELEASES_PER_PAGE&page=$page"))
      val releases = try { JSONArray(raw) } catch (_: Exception) { throw UpdateRejected("GitHub 返回的发布列表无效。") }
      for (index in 0 until releases.length()) {
        val release = releases.optJSONObject(index) ?: continue
        val tag = release.opt("tag_name") as? String ?: continue
        val match = RELEASE_TAG.matchEntire(tag) ?: continue
        val versionName = match.groupValues[1]
        val beta = match.groupValues[2].isNotEmpty()
        val feed = if (beta) UpdateChannel.BETA else UpdateChannel.STABLE
        if (feed !in wanted || feed in found || versionName.length > 64 ||
          release.opt("draft") != false || release.opt("prerelease") != beta) continue
        val assets = release.optJSONArray("assets") ?: continue
        val uploadedNames = (0 until assets.length()).mapNotNull { assetIndex ->
          val asset = assets.optJSONObject(assetIndex) ?: return@mapNotNull null
          if (asset.opt("state") == "uploaded") asset.opt("name") as? String else null
        }
        if (GITHUB_MANIFEST_ASSET !in uploadedNames || apkName(versionName) !in uploadedNames) continue
        found[feed] = ManifestFeed(feed, assetUrl(tag, GITHUB_MANIFEST_ASSET), versionName)
      }
      if (releases.length() < RELEASES_PER_PAGE) break
      page++
    }
    return found.values.toList()
  }

  fun apkUrl(release: UpdateManifest): URI {
    val tag = "v" + release.versionName
    if (!RELEASE_TAG.matches(tag)) throw UpdateRejected("GitHub 安装包的版本无效。")
    val expected = assetUrl(tag, apkName(release.versionName))
    if (release.apkPath != expected.rawPath) {
      throw UpdateRejected("签名清单中的 GitHub 安装包地址与所配置的仓库或版本不一致。")
    }
    return expected
  }

  private fun apkName(versionName: String): String = "Muster-Android-$versionName.apk"
  private fun assetUrl(tag: String, asset: String): URI = URI("https://github.com/$repository/releases/download/$tag/$asset")
}
