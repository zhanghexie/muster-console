package expo.modules.musterremoteconnection

import android.content.Context
import android.os.Build
import android.view.View
import android.view.WindowInsetsController
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.views.ExpoView

class MusterAndroidWindowStyleModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("MusterAndroidWindowStyle")
    View(AndroidWindowStyleView::class) {
      Prop("dark") { view, dark: Boolean -> view.setDark(dark) }
    }
  }
}

class AndroidWindowStyleView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private var dark = false
  private val applyAppearance = Runnable { if (isAttachedToWindow) applyStatusBarAppearance() }

  fun setDark(value: Boolean) {
    dark = value
    scheduleAppearance()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    scheduleAppearance()
  }

  override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
    super.onWindowFocusChanged(hasWindowFocus)
    if (hasWindowFocus) scheduleAppearance()
  }

  override fun onDetachedFromWindow() {
    removeCallbacks(applyAppearance)
    super.onDetachedFromWindow()
  }

  private fun scheduleAppearance() {
    if (!isAttachedToWindow) return
    // React Native copies the activity's appearance as it shows the dialog.
    // Apply after that native transaction, using the latest prop for this view.
    removeCallbacks(applyAppearance)
    post(applyAppearance)
  }

  @Suppress("DEPRECATION")
  private fun applyStatusBarAppearance() {
    if (Build.VERSION.SDK_INT >= 30) {
      val mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
      windowInsetsController?.setSystemBarsAppearance(if (dark) 0 else mask, mask)
    } else {
      val flag = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
      val decor = rootView
      val flags = decor.systemUiVisibility
      decor.systemUiVisibility = if (dark) flags and flag.inv() else flags or flag
    }
  }
}
