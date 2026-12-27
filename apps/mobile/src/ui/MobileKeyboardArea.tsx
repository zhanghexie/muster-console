import { useState, useSyncExternalStore } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, View, type ViewProps } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { layout } from './theme';

type Props = Pick<ViewProps, 'children' | 'accessibilityElementsHidden' | 'importantForAccessibility'>;

function subscribeKeyboard(changed: () => void) {
  const shown = Keyboard.addListener('keyboardDidShow', changed);
  const hidden = Keyboard.addListener('keyboardDidHide', changed);
  return () => {
    shown.remove();
    hidden.remove();
  };
}

function keyboardTop() {
  return Keyboard.metrics()?.screenY ?? Infinity;
}

export function useMobileKeyboardVisible() {
  return useSyncExternalStore(subscribeKeyboard, keyboardTop) !== Infinity;
}

function AndroidKeyboardArea(props: Props) {
  const { top } = useSafeAreaInsets();
  const [height, setHeight] = useState(0);
  const imeTop = useSyncExternalStore(subscribeKeyboard, keyboardTop);
  // The dialog is edge-to-edge. Use IME metrics only while it is visible, since
  // Android's hide event contains a display-frame height instead of a screen Y.
  const paddingBottom = Math.max(0, top + height - imeTop);
  return <View {...props} testID="android-keyboard-area" style={[layout.fill, { paddingBottom }]}
    onLayout={({ nativeEvent }) => setHeight(nativeEvent.layout.height)} />;
}

export function MobileKeyboardArea(props: Props) {
  const { top } = useSafeAreaInsets();
  return Platform.OS === 'android'
    ? <AndroidKeyboardArea {...props} />
    : <KeyboardAvoidingView {...props} behavior="padding" keyboardVerticalOffset={top} style={layout.fill} />;
}
