import { requireNativeView, requireOptionalNativeModule } from 'expo';
import { View, type ViewProps } from 'react-native';

type Props = ViewProps & { trailingWidth: number };
const NativeBoundary = requireOptionalNativeModule('MusterHandoff') ? requireNativeView<Props>('MusterHandoff') : null;

export const nativeSwipeBoundary = !!NativeBoundary;

export function SwipeBoundary({ trailingWidth, ...props }: Props) {
  return NativeBoundary ? <NativeBoundary trailingWidth={trailingWidth} {...props} /> : <View {...props} />;
}
