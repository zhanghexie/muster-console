package expo.modules.musterremoteconnection

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PredictiveBackGestureTest {
  @Test fun cancellingReturnsTheGestureTargetOnce() {
    val gesture = PredictiveBackGesture()
    assertEquals(PredictiveBackTarget.MODAL, gesture.start(keyboardVisible = false))
    assertEquals(PredictiveBackTarget.MODAL, gesture.cancel())
    assertNull(gesture.target)
    assertNull(gesture.cancel())
  }

  @Test fun keyboardOwnsItsGestureEvenWhenInsetsChangeBeforeCommit() {
    val gesture = PredictiveBackGesture()
    assertEquals(PredictiveBackTarget.KEYBOARD, gesture.start(keyboardVisible = true))
    assertEquals(PredictiveBackTarget.KEYBOARD, gesture.commit(keyboardVisible = false))
    assertNull(gesture.target)
  }

  @Test fun aReturnWithoutProgressStillPrefersTheVisibleKeyboard() {
    val gesture = PredictiveBackGesture()
    assertEquals(PredictiveBackTarget.KEYBOARD, gesture.commit(keyboardVisible = true))
    assertEquals(PredictiveBackTarget.MODAL, gesture.commit(keyboardVisible = false))
  }
}
