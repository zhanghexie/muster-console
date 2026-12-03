package expo.modules.musterremoteconnection

import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

class RemoteConnectionRunTest {
  @After fun clearRun() {
    RemoteConnectionRun.active()?.let { RemoteConnectionRun.finish(it.id, "test") }
  }

  @Test fun startupTimeoutBeforePromotionWaitsForTheSameServiceToStop() = runBlocking {
    val run = RemoteConnectionRun.create()
    var stops = 0
    val failure = runCatching {
      RemoteConnectionRun.awaitStartup(run, 0) { stops++; true }
    }.exceptionOrNull()

    assertTrue(failure is RemoteConnectionException)
    assertEquals("锁屏连接启动超时，请返回 Muster 后重试。", failure?.message)
    assertEquals(0, stops)
    assertSame(run, RemoteConnectionRun.active())
    assertEquals("error", run.stopReason)
    assertTrue(run.ready.isCompleted)
    assertEquals(failure?.message, runCatching { run.ready.await() }.exceptionOrNull()?.message)
    assertFalse(run.ended.isCompleted)

    // A pending Android start still finds this run. Once promoted, the recorded
    // stop reason lets onStartCommand finish it before starting the headless task.
    run.promoted = true
    assertFalse(RemoteConnectionRun.acknowledge(run.id))
    assertFalse(RemoteConnectionRun.running)
    RemoteConnectionRun.finish(run.id, checkNotNull(run.stopReason))
    assertTrue(run.ended.isCompleted)
    assertNull(RemoteConnectionRun.active())
    assertNotEquals(run.id, RemoteConnectionRun.create().id)
  }

  @Test fun startupTimeoutAfterPromotionCanStopAndroidAndWaitForItsCleanup() = runBlocking {
    val run = RemoteConnectionRun.create()
    run.promoted = true
    var stops = 0
    val failure = runCatching {
      RemoteConnectionRun.awaitStartup(run, 0) { stops++; true }
    }.exceptionOrNull()

    assertTrue(failure is RemoteConnectionException)
    assertEquals(1, stops)
    assertEquals("error", run.stopReason)
    assertSame(run, RemoteConnectionRun.active())
    assertFalse(run.ended.isCompleted)
    RemoteConnectionRun.finish(run.id, checkNotNull(run.stopReason))
    assertTrue(run.ended.isCompleted)
  }

  @Test fun aStaleTimeoutCannotStopTheReplacementRun() = runBlocking {
    val old = RemoteConnectionRun.create()
    RemoteConnectionRun.finish(old.id, "app")
    val current = RemoteConnectionRun.create()
    var stops = 0
    val failure = runCatching {
      RemoteConnectionRun.awaitStartup(old, 0) { stops++; true }
    }.exceptionOrNull()

    assertTrue(failure is RemoteConnectionException)
    assertEquals(0, stops)
    assertSame(current, RemoteConnectionRun.active())
    assertNull(current.stopReason)
  }

  @Test fun onlyThePromotedCurrentRunCanArmRecoveryAndDoesSoBeforePublishing() {
    val first = RemoteConnectionRun.create()
    assertFalse(first.recovering)
    val armed = mutableListOf<String>()
    val arm: (RemoteRun) -> Unit = { run ->
      assertFalse(RemoteConnectionRun.running)
      armed.add(run.leaseToken)
    }
    assertFalse(RemoteConnectionRun.acknowledge(first.id, arm))
    assertTrue(armed.isEmpty())
    first.promoted = true
    assertTrue(RemoteConnectionRun.acknowledge(first.id, arm))
    assertTrue(RemoteConnectionRun.acknowledge(first.id, arm))
    assertEquals(listOf(first.leaseToken), armed)
    RemoteConnectionRun.finish(first.id, "system")

    val recovered = RemoteConnectionRun.create(first.leaseToken, recovering = true)
    assertTrue(recovered.recovering)
    recovered.promoted = true
    assertNotEquals(first.id, recovered.id)
    assertFalse(RemoteConnectionRun.acknowledge(first.id, arm))
    assertTrue(RemoteConnectionRun.acknowledge(recovered.id, arm))
    assertEquals(listOf(first.leaseToken, recovered.leaseToken), armed)
    RemoteConnectionRun.finish(recovered.id, "app")
    val manual = RemoteConnectionRun.create()
    assertNotEquals(first.leaseToken, manual.leaseToken)
    assertFalse(manual.recovering)
  }
}
