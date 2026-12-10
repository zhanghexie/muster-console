package expo.modules.musterremoteconnection

import android.content.Context
import android.os.Build
import android.view.WindowInsets
import androidx.activity.BackEventCompat
import androidx.activity.ComponentDialog
import androidx.activity.OnBackPressedCallback
import androidx.activity.findViewTreeOnBackPressedDispatcherOwner
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView

internal enum class PredictiveBackTarget { MODAL, KEYBOARD }

internal class PredictiveBackGesture {
  var target: PredictiveBackTarget? = null
    private set

  fun start(keyboardVisible: Boolean): PredictiveBackTarget {
    val next = targetFor(keyboardVisible)
    target = next
    return next
  }

  fun cancel(): PredictiveBackTarget? = target.also { target = null }

  fun commit(keyboardVisible: Boolean): PredictiveBackTarget = cancel() ?: targetFor(keyboardVisible)

  private fun targetFor(keyboardVisible: Boolean) =
    if (keyboardVisible) PredictiveBackTarget.KEYBOARD else PredictiveBackTarget.MODAL
}

class MusterAndroidPredictiveBackModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MusterAndroidPredictiveBack")
    View(AndroidPredictiveBackView::class) {
      Events("onPredictiveBack")
      Prop("enabled") { view, enabled: Boolean -> view.setBackEnabled(enabled) }
    }
  }
}

class AndroidPredictiveBackView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onPredictiveBack by EventDispatcher<Map<String, Any>>()
  private val gesture = PredictiveBackGesture()
  private val registration = Runnable { registerForDialog() }
  private var backEnabled = false
  private var registeredDialog: ComponentDialog? = null
  private val backCallback = object : OnBackPressedCallback(true) {
    override fun handleOnBackStarted(backEvent: BackEventCompat) {
      cancelGesture()
      if (gesture.start(keyboardVisible()) == PredictiveBackTarget.MODAL) sendProgress("start", backEvent)
    }

    override fun handleOnBackProgressed(backEvent: BackEventCompat) {
      if (gesture.target == PredictiveBackTarget.MODAL) sendProgress("progress", backEvent)
    }

    override fun handleOnBackCancelled() = cancelGesture()

    override fun handleOnBackPressed() {
      when (gesture.commit(keyboardVisible())) {
        PredictiveBackTarget.MODAL -> onPredictiveBack(mapOf("type" to "invoke"))
        PredictiveBackTarget.KEYBOARD -> windowInsetsController?.hide(WindowInsets.Type.ime())
      }
    }
  }

  fun setBackEnabled(value: Boolean) {
    if (backEnabled == value) return
    backEnabled = value
    updateRegistration()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    updateRegistration()
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    updateRegistration()
  }

  override fun onDetachedFromWindow() {
    removeCallbacks(registration)
    unregister()
    super.onDetachedFromWindow()
  }

  private fun updateRegistration() {
    removeCallbacks(registration)
    if (backEnabled && Build.VERSION.SDK_INT >= 34 && isAttachedToWindow && hasWindowFocus()) {
      post(registration)
    } else {
      unregister()
    }
  }

  private fun registerForDialog() {
    if (!backEnabled || !isAttachedToWindow || !hasWindowFocus()) return
    // React Native's Modal owns a ComponentDialog and adds its fallback before showing the dialog.
    // Stack above it on this window's dispatcher, without consuming activity-root back or raising IME priority.
    val dialog = findViewTreeOnBackPressedDispatcherOwner() as? ComponentDialog ?: return
    if (registeredDialog === dialog) return
    unregister()
    dialog.onBackPressedDispatcher.addCallback(backCallback)
    registeredDialog = dialog
  }

  private fun unregister() {
    if (registeredDialog == null) return
    registeredDialog = null
    cancelGesture()
    backCallback.remove()
  }

  private fun keyboardVisible(): Boolean = rootWindowInsets?.isVisible(WindowInsets.Type.ime()) == true

  private fun cancelGesture() {
    if (gesture.cancel() == PredictiveBackTarget.MODAL) onPredictiveBack(mapOf("type" to "cancel"))
  }

  private fun sendProgress(type: String, event: BackEventCompat) {
    val edge = when (event.swipeEdge) {
      BackEventCompat.EDGE_LEFT -> "left"
      BackEventCompat.EDGE_RIGHT -> "right"
      else -> "none"
    }
    onPredictiveBack(mapOf("type" to type, "progress" to event.progress.coerceIn(0f, 1f).toDouble(), "edge" to edge))
  }
}
