package expo.modules.musterhandoff

import android.content.Context
import android.view.MotionEvent
import android.view.ViewParent
import com.facebook.react.uimanager.RootView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

// A fast flick can reach the Compose pager before JS receives touchStart.
// A cancellation means the vertical list can already own the drag. Sending
// false at that point would override the list's own interception request.
internal fun rowInterceptChange(action: Int, x: Float, width: Int, trailingPixels: Float): Boolean? =
  when {
    action == MotionEvent.ACTION_DOWN && x >= width - trailingPixels -> true
    action == MotionEvent.ACTION_UP -> false
    else -> null
  }

class MusterRowGestureView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  var trailingWidth = 0f
  private var root: ViewParent? = null

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    val action = event.actionMasked
    val change = rowInterceptChange(action, event.x, width, trailingWidth * resources.displayMetrics.density)
    if (change == true) {
      // Skip the list between the row and the React root so it can still scroll.
      var ancestor = parent
      while (ancestor != null && ancestor !is RootView) ancestor = ancestor.parent
      root = ancestor
      root?.requestDisallowInterceptTouchEvent(true)
    }
    val handled = super.dispatchTouchEvent(event)
    if (change == false) root?.requestDisallowInterceptTouchEvent(false)
    if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) root = null
    return handled
  }
}
