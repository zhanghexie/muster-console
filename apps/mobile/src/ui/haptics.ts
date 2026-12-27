import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

export function feedback(kind: 'menu' | 'selection' | 'success') {
  // Haptics are supplementary. Always leave the visible acknowledgement in place.
  const vibration = Platform.OS === 'android'
    ? Haptics.performAndroidHapticsAsync(kind === 'menu' ? Haptics.AndroidHaptics.Long_Press :
      kind === 'success' ? Haptics.AndroidHaptics.Confirm : Haptics.AndroidHaptics.Context_Click)
    : kind === 'menu' ? Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
      : kind === 'success' ? Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success) : Haptics.selectionAsync();
  void vibration.catch(() => {});
}
