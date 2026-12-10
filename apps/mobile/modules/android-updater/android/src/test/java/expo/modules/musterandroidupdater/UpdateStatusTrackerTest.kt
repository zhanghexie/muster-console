package expo.modules.musterandroidupdater

import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Test

class UpdateStatusTrackerTest {
  private val installed = InstalledUpdateApp("com.muster.mobile", 7, "0.1.7", null, null)
  private val release = offer(8)
  private val idle = UpdateStatusSnapshot(installed, release, null)

  @Test fun firstStatusReaderObservesProgressWithoutWaitingForTheDownloadingWriterToUnlock() = runBlocking {
    val tracker = UpdateStatusTracker()
    tracker.work.withLock {
      val firstRead = async(start = CoroutineStart.UNDISPATCHED) {
        tracker.read { error("Busy reader attempted locked cache reads") }
      }
      assertFalse(firstRead.isCompleted)

      tracker.load { idle }
      val initial = UpdateDownloadProgress(8, 0, 2048)
      tracker.beginDownload(idle, initial)
      val replayed = initial.copy(receivedBytes = 731)
      tracker.progress(replayed)
      val visible = withTimeout(1000) { firstRead.await() }
      assertEquals(visible.offered!!.release.versionCode, visible.downloading!!.versionCode)
      assertEquals(replayed, visible.downloading)
      assertNull(visible.downloaded)

      val transferred = initial.copy(receivedBytes = 2048)
      tracker.progress(transferred)
      assertEquals(transferred, tracker.read { error("Busy hash verification blocked status") }.downloading)
      // All bytes are present, but they become installable only after promotion.
      assertNull(tracker.read { error("Busy hash verification blocked status") }.downloaded)
      tracker.finishDownload(idle.copy(downloaded = release))
      val end = tracker.read { error("Terminal status tried to acquire the worker mutex") }
      assertNull(end.downloading)
      assertEquals(release, end.downloaded)
    }
  }

  @Test fun firstReaderGetsInitializationFailureWhileWriterIsStillLockedAndARefreshCanRetry() = runBlocking {
    val tracker = UpdateStatusTracker()
    val unavailable = UpdateRejected("更新服务尚未启动。")
    tracker.work.withLock {
      val waiting = async(start = CoroutineStart.UNDISPATCHED) {
        runCatching { tracker.read { error("Busy reader attempted locked cache reads") } }
      }
      assertFalse(waiting.isCompleted)
      assertSame(unavailable, assertThrows(UpdateRejected::class.java) { tracker.load { throw unavailable } })
      assertSame(unavailable, withTimeout(1000) { waiting.await() }.exceptionOrNull())
    }
    assertEquals(idle, tracker.read { idle })
  }

  @Test fun remountRetainsOnlyTheFailureForTheVisibleOfferUntilARetryOrSuccess() = runBlocking {
    val tracker = UpdateStatusTracker()
    val failure = UpdateDownloadFailure(8, "安装包下载中断，请检查网络后重试。")
    val starting = UpdateDownloadProgress(8, 0, 2048)
    tracker.work.withLock {
      tracker.load { idle }
      tracker.beginDownload(idle, starting)
      tracker.finishDownload(idle, failure)
      tracker.progress(starting.copy(receivedBytes = 731))
      val ended = tracker.read { error("Busy reader attempted locked cache reads") }
      assertNull(ended.downloading)
      assertEquals(failure, ended.downloadFailure)
    }
    assertEquals(failure, tracker.read { idle }.downloadFailure)
    assertEquals(failure, tracker.read { idle }.downloadFailure)
    tracker.work.withLock {
      assertThrows(UpdateRejected::class.java) { tracker.load { throw UpdateRejected("更新服务尚未启动。") } }
      assertEquals(failure, tracker.read { error("Busy reader attempted locked cache reads") }.downloadFailure)
    }
    assertEquals(failure, tracker.read { idle }.downloadFailure)

    tracker.work.withLock {
      tracker.beginDownload(idle, starting)
      val retried = tracker.read { error("Busy reader attempted locked cache reads") }
      assertNull(retried.downloadFailure)
      assertEquals(starting, retried.downloading)
      tracker.finishDownload(idle, failure)
    }
    val newerOffer = idle.copy(offered = offer(9))
    assertNull(tracker.read { newerOffer }.downloadFailure)
    assertNull(tracker.read { idle }.downloadFailure)
    tracker.work.withLock {
      tracker.finishDownload(idle.copy(downloaded = release), failure)
      val verified = tracker.read { error("Busy reader attempted locked cache reads") }
      assertNull(verified.downloadFailure)
      assertEquals(release, verified.downloaded)
    }
  }

  private fun offer(version: Int): SignedUpdate = SignedUpdate(
    UpdateManifest(version, "0.1.$version", 2048, "a".repeat(64), "/android/muster-$version.apk"),
    "fixture-$version",
  )
}
