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
    RemoteConnectionRecovery({ saved }, { saved = it }, {
      if (canClear) saved = null
      canClear
    }, pid, boot, allowsRestart)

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
