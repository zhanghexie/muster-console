package expo.modules.musterremoteconnection

import android.app.ApplicationExitInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteConnectionRecoveryTest {
  private val token = "30cfabb4-627e-11ef-bc41-4313e810d23e"
  private val otherToken = "b8cdb181-6bf4-4408-836e-cb0bb439b0b1"
  private var saved: RemoteConnectionMarker? = null
  private var canClear = true

  private fun recovery(pid: Int, boot: Int = 17, allowsRestart: (Int) -> Boolean = { true }) =
    recoveryWithExitHistory(pid, boot, { oldPid ->
      if (allowsRestart(oldPid)) null else RemoteConnectionExit(oldPid, ApplicationExitInfo.REASON_USER_REQUESTED, 0)
    })

  private fun afterReplacement(
    boot: Int = 17,
    sdk: Int = 34,
    exit: RemoteConnectionExit? = RemoteConnectionExit(122, ApplicationExitInfo.REASON_PACKAGE_UPDATED, 200_001),
    latestExit: RemoteConnectionExit? = exit,
    lastUpdate: Long? = 200_000,
    now: Long = 220_000,
  ) = recoveryWithExitHistory(510, boot, { previousPid ->
    assertEquals(122, previousPid)
    exit
  }, { previousExit -> remoteConnectionReplacementIsCurrent(sdk, previousExit, latestExit, lastUpdate, now) })

  private fun recoveryWithExitHistory(
    pid: Int,
    boot: Int,
    previousExit: (Int) -> RemoteConnectionExit?,
    isCurrentPackageReplacement: (RemoteConnectionExit) -> Boolean = { false },
  ) =
    RemoteConnectionRecovery({ saved }, { saved = it }, {
      if (canClear) saved = null
      canClear
    }, pid, boot, previousExit, isCurrentPackageReplacement)

  @Test fun aHealthyRestartCanRecoverTheExistingLeaseOnceAndRearmAfterAcknowledgment() {
    val first = recovery(122)
    first.arm(token)
    val second = recovery(510)
    assertEquals(token, second.consume())
    assertNull(second.consume())
    second.arm(token)
    assertEquals(token, recovery(713).consume())
  }

  @Test fun anotherBootOrAnIntentionalPreviousExitCannotRecoverTheLease() {
    recovery(122).arm(token)
    assertNull(recovery(510, boot = 18).consume())
    assertNull(saved)

    recovery(122).arm(token)
    assertNull(recovery(510) { pid ->
      assertEquals(122, pid)
      false
    }.consume())
    assertNull(saved)
  }

  @Test fun invalidOrUnavailableMarkerCannotRecover() {
    recovery(122, boot = -1).arm(token)
    assertNull(saved)
    recovery(122).arm(token)
    assertNull(recovery(122).consume())
    assertNull(saved)
    assertNull(RemoteConnectionMarker.decode("invalid lease data"))
    assertNull(RemoteConnectionMarker.decode("$token 0 17"))
    assertNull(RemoteConnectionMarker.decode("$token 122 -1"))
    val encoded = RemoteConnectionMarker(token, 122, 17)
    assertEquals(encoded, RemoteConnectionMarker.decode(encoded.encode()))
  }

  @Test fun aNotificationStopClearsItsOwnLeaseWhileAnOldTokenCannotClearTheNextLease() {
    val first = recovery(122)
    first.arm(token)
    val second = recovery(510)
    second.stop(token)
    assertNull(second.consume())
    second.arm(otherToken)
    second.stop(token)
    assertEquals(otherToken, recovery(713).consume())
  }

  @Test fun theServiceCannotRecoverWithoutConsumingTheOldMarker() {
    recovery(122).arm(token)
    canClear = false
    assertNull(recovery(510).consume())
  }

  @Test fun aVerifiedReplacementConsumesTheLegacyLeaseOnceEvenAfterAStickyCallback() {
    saved = RemoteConnectionMarker.decode("$token 122 17")
    val replacement = afterReplacement()

    assertNull(replacement.consume())
    assertEquals(RemoteConnectionMarker(token, 122, 17), saved)
    assertEquals(token, replacement.consumePackageReplacement())
    assertNull(replacement.consumePackageReplacement())
    assertNull(replacement.consume())
  }

  @Test fun aReplacementFromAnotherBootIsPrunedButCannotClearThisProcessLease() {
    recovery(122).arm(token)
    assertNull(afterReplacement(boot = 18).consumePackageReplacement())
    assertNull(saved)

    recovery(510).arm(otherToken)
    assertNull(afterReplacement().consumePackageReplacement())
    assertEquals(RemoteConnectionMarker(otherToken, 510, 17), saved)
  }

  @Test fun onlyARecentMatchingPackageExitOnAndroid14OrLaterQualifies() {
    val updateExit = RemoteConnectionExit(122, ApplicationExitInfo.REASON_PACKAGE_UPDATED, 200_000)
    for (replacement in listOf(
      afterReplacement(sdk = 33),
      afterReplacement(exit = null),
      afterReplacement(exit = updateExit.copy(reason = ApplicationExitInfo.REASON_USER_REQUESTED)),
      afterReplacement(exit = updateExit.copy(reason = ApplicationExitInfo.REASON_PERMISSION_CHANGE)),
      afterReplacement(exit = updateExit.copy(reason = ApplicationExitInfo.REASON_LOW_MEMORY)),
      afterReplacement(exit = updateExit.copy(timestamp = 169_999)),
      afterReplacement(exit = updateExit.copy(timestamp = 230_001), now = 230_002),
      afterReplacement(exit = updateExit, now = 320_001),
      afterReplacement(lastUpdate = null),
      afterReplacement(lastUpdate = 220_001, now = 220_000),
    )) {
      recovery(122).arm(token)
      assertNull(replacement.consumePackageReplacement())
      assertNull(saved)
    }
  }

  @Test fun aNewerMainProcessExitMakesTheUnconsumedOldReplacementIneligible() {
    val newerExit = RemoteConnectionExit(405, ApplicationExitInfo.REASON_USER_REQUESTED, 201_000)
    for (latestExit in listOf(newerExit, newerExit.copy(pid = 122), null)) {
      recovery(122).arm(token)
      assertNull(afterReplacement(latestExit = latestExit).consumePackageReplacement())
      assertNull(saved)
    }
  }

  @Test fun aReplacementCannotRecoverIfClearFailsAndAnExplicitStopCanStillPruneTheLease() {
    recovery(122).arm(token)
    canClear = false
    val replacement = afterReplacement()
    assertNull(replacement.consumePackageReplacement())
    assertEquals(RemoteConnectionMarker(token, 122, 17), saved)

    canClear = true
    replacement.stop(token)
    assertNull(saved)
    assertNull(replacement.consumePackageReplacement())
  }

  @Test fun exitHistoryBlocksUserStopsAndKnownFailuresButAllowsSystemReclaim() {
    for (reason in listOf(
      ApplicationExitInfo.REASON_USER_REQUESTED,
      ApplicationExitInfo.REASON_USER_STOPPED,
      ApplicationExitInfo.REASON_PERMISSION_CHANGE,
      ApplicationExitInfo.REASON_PACKAGE_UPDATED,
      ApplicationExitInfo.REASON_EXIT_SELF,
      ApplicationExitInfo.REASON_CRASH,
      ApplicationExitInfo.REASON_CRASH_NATIVE,
      ApplicationExitInfo.REASON_ANR,
    )) assertTrue(remoteConnectionExitPreventsRestart(reason))

    assertFalse(remoteConnectionExitPreventsRestart(ApplicationExitInfo.REASON_LOW_MEMORY))
    assertFalse(remoteConnectionExitPreventsRestart(ApplicationExitInfo.REASON_SIGNALED))
    assertFalse(remoteConnectionExitPreventsRestart(null))
  }
}
