package expo.modules.musterremoteconnection

import org.junit.Assert.assertEquals
import org.junit.Test

class NetworkRouteChangesTest {
  @Test fun aLateLossForThePreviousNetworkDoesNotInterruptTheNewDefaultNetwork() {
    val routes = mutableListOf<String?>()
    val changes = NetworkRouteChanges { routes.add(it) }

    changes.available("wifi")
    changes.available("cellular")
    changes.lost("wifi")
    changes.available("cellular")

    assertEquals(listOf("wifi", "cellular"), routes)
  }

  @Test fun lossIsPublishedOnceAndTheSameRouteCanBecomeAvailableAgain() {
    val routes = mutableListOf<String?>()
    val changes = NetworkRouteChanges { routes.add(it) }

    changes.lost("wifi")
    changes.available("wifi")
    changes.available("wifi")
    changes.lost("wifi")
    changes.lost("wifi")
    changes.available("wifi")

    assertEquals(listOf("wifi", null, "wifi"), routes)
  }
}
