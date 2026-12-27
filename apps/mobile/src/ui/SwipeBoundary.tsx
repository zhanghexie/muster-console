import { View, type ViewProps } from 'react-native';

export const nativeSwipeBoundary = false;

export function SwipeBoundary({ trailingWidth: _width, ...props }: ViewProps & { trailingWidth: number }) {
  return <View {...props} />;
}
