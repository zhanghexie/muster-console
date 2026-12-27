package expo.modules.musterhandoff

import android.view.MotionEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MusterRowGestureTest {
  @Test fun reserveOnlyTheTrailingColumnAndReleaseAtTheEndOfTheFlick() {
    assertNull(rowInterceptChange(MotionEvent.ACTION_DOWN, 200f, 640, 170f))
    assertEquals(true, rowInterceptChange(MotionEvent.ACTION_DOWN, 530f, 640, 170f))
    assertNull(rowInterceptChange(MotionEvent.ACTION_MOVE, 340f, 640, 170f))
    assertEquals(false, rowInterceptChange(MotionEvent.ACTION_UP, 100f, 640, 170f))
  }

  @Test fun verticalListInterceptionDoesNotSendAnUnlockToThePager() {
    assertEquals(true, rowInterceptChange(MotionEvent.ACTION_DOWN, 550f, 640, 170f))
    assertNull(rowInterceptChange(MotionEvent.ACTION_CANCEL, 550f, 640, 170f))
  }
}
