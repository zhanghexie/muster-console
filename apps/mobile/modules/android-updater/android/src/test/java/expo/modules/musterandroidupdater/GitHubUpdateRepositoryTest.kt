package expo.modules.musterandroidupdater

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class GitHubUpdateRepositoryTest {
  private val repository = GitHubUpdateRepository("zhanghexie/muster-console")

  @Test fun picksOnlyPublishedReleasesWithBothAndroidAssets() {
    val releases = JSONArray()
      .put(release("v0.1.38-beta.2", true, draft = true))
      .put(release("v0.1.38-beta.1", true, includeApk = false))
      .put(release("android-v0.1.0-beta.1", true))
      .put(release("v0.1.37", true))
      .put(release("v0.1.36-beta.8", true))
      .put(release("v0.1.36", false))
    val stable = repository.feeds(UpdateChannel.STABLE) { releases.toString() }
    assertEquals(listOf("0.1.36"), stable.map { it.githubVersionName })
    val beta = repository.feeds(UpdateChannel.BETA) { releases.toString() }
    assertEquals(listOf(UpdateChannel.BETA, UpdateChannel.STABLE), beta.map { it.channel })
    assertEquals(listOf("0.1.36-beta.8", "0.1.36"), beta.map { it.githubVersionName })
    assertEquals("https://github.com/zhanghexie/muster-console/releases/download/v0.1.36-beta.8/android-update.jws",
      beta.first().url.toString())
  }

  @Test fun scansPastDesktopOnlyReleasesToFindTheLastAndroidRelease() {
    val page = JSONArray()
    repeat(30) { page.put(release("v0.1.40-beta.${30 - it}", true, includeApk = false)) }
    val calls = mutableListOf<String>()
    val feed = repository.feeds(UpdateChannel.BETA) { uri ->
      calls.add(uri.toString())
      if (calls.size == 1) page.toString() else JSONArray().put(release("v0.1.36-beta.8", true)).toString()
    }
    assertEquals(listOf(
      "https://api.github.com/repos/zhanghexie/muster-console/releases?per_page=30&page=1",
      "https://api.github.com/repos/zhanghexie/muster-console/releases?per_page=30&page=2",
    ), calls)
    assertEquals(listOf("0.1.36-beta.8"), feed.map { it.githubVersionName })
  }

  @Test fun signedApkPathMustMatchTheAppRepositoryAndVersion() {
    val expected = "/zhanghexie/muster-console/releases/download/v0.1.36-beta.8/Muster-Android-0.1.36-beta.8.apk"
    val manifest = UpdateManifest(2, "0.1.36-beta.8", 2048, "a".repeat(64), expected)
    assertEquals("https://github.com$expected", repository.apkUrl(manifest).toString())
    for (other in listOf(expected.replace("zhanghexie", "another-owner"), expected.replace("beta.8", "beta.7"),
      "https://github.com$expected", "/$expected", "/private/apk.jar")) {
      assertThrows(UpdateRejected::class.java) { repository.apkUrl(manifest.copy(apkPath = other)) }
    }
    assertThrows(UpdateRejected::class.java) { GitHubUpdateRepository("https://github.com/zhanghexie/muster-console") }
  }

  private fun release(tag: String, prerelease: Boolean, draft: Boolean = false, includeApk: Boolean = true): JSONObject {
    val assets = JSONArray().put(JSONObject().put("name", "android-update.jws").put("state", "uploaded"))
    if (includeApk) assets.put(JSONObject().put("name", "Muster-Android-${tag.removePrefix("v")}.apk").put("state", "uploaded"))
    return JSONObject().put("tag_name", tag).put("draft", draft).put("prerelease", prerelease).put("assets", assets)
  }
}
