package expo.modules.musterandroidupdater

import org.junit.Assert.assertEquals
import org.junit.Test

class UpdateInstallRequestTest {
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
}
