package expo.modules.musterandroidupdater

import android.content.pm.PackageInstaller
import org.junit.Assert.assertEquals
import org.junit.Test

class UpdateInstallRequestTest {
  private val hasDeveloperVerificationReason: (String) -> Boolean = {
    it == "android.content.pm.extra.DEVELOPER_VERIFICATION_FAILURE_REASON"
  }
  @Test fun newerVerifiedPackageCanReplaceAnUnopenedConfirmation() {
    assertEquals(InstallRequest.CONTINUE, resolveInstallRequest(2, 2, InstallPhase.AWAITING_CONFIRMATION))
    assertEquals(InstallRequest.REPLACE, resolveInstallRequest(3, 2, InstallPhase.AWAITING_CONFIRMATION))
  }

  @Test fun keepsPreparingAndHandedOffInstallationsAndRejectsAnOlderRequest() {
    assertEquals(InstallRequest.WAIT, resolveInstallRequest(3, 2, InstallPhase.PREPARING))
    assertEquals(InstallRequest.WAIT, resolveInstallRequest(3, 2, InstallPhase.HANDED_TO_ANDROID))
    assertEquals(InstallRequest.WAIT, resolveInstallRequest(1, 2, InstallPhase.AWAITING_CONFIRMATION))
    assertEquals(InstallRequest.START, resolveInstallRequest(3, null, null))
  }

  @Test fun installerAbortWithTheOfficialVerifierReasonIsNotUserCancellation() {
    assertEquals("verification-failed", terminalInstallState(PackageInstaller.STATUS_FAILURE_ABORTED, hasDeveloperVerificationReason))
  }

  @Test fun userCancellationAndOtherTerminalStatusesKeepTheirExistingStates() {
    assertEquals("cancelled", terminalInstallState(PackageInstaller.STATUS_FAILURE_ABORTED) { it == PackageInstaller.EXTRA_STATUS_MESSAGE })
    assertEquals("failed", terminalInstallState(PackageInstaller.STATUS_FAILURE_BLOCKED, hasDeveloperVerificationReason))
    assertEquals("installed", terminalInstallState(PackageInstaller.STATUS_SUCCESS, hasDeveloperVerificationReason))
  }
}
