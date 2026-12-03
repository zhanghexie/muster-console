import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { Clipboard, Linking, Text } from 'react-native';
import { NativeMarkdown } from '../NativeMarkdown';
import { renderNativeMermaid } from '../NativeMermaid';
import { useMobileTheme } from '../theme';

jest.mock('@expo/vector-icons/Ionicons', () => () => null);

jest.mock('react-native-svg/css', () => ({
  SvgCss: ({ xml }: { xml: string }) => {
    const { View } = require('react-native');
    return <View testID="native-svg" accessibilityValue={{ text: xml }} />;
  },
}));

jest.mock('react-native-svg', () => ({
  SvgXml: ({ xml }: { xml: string }) => {
    const { View } = require('react-native');
    return <View testID="formula-svg" accessibilityValue={{ text: xml }} />;
  },
}));

function Preview({ text, renderImage }: {
  text: string; renderImage?: (source: string, alt: string, title?: string) => React.ReactNode;
}) {
  const { colors } = useMobileTheme();
  return <NativeMarkdown text={text} colors={colors} renderImage={renderImage} />;
}

it('paints a real horizontally scrolling GFM table with preserved alignment and formatted cells', () => {
  render(<Preview text={'| 场景 | 数据 | 状态 |\n| --- | ---: | :---: |\n| 上传 | **128** | ~~未提交~~ |'} />);
  expect(screen.getByLabelText('Markdown 表格')).toHaveProp('horizontal', true);
  expect(screen.getByLabelText('Markdown 表格')).toHaveProp('overScrollMode', 'never');
  expect(screen.getByTestId('markdown-table')).toBeVisible();
  expect(screen.getByRole('header', { name: '场景' })).toBeVisible();
  expect(screen.getByText('数据')).toHaveStyle({ textAlign: 'right' });
  expect(screen.getByText('128')).toHaveStyle({ fontWeight: '700' });
  expect(screen.getByText('未提交')).toHaveStyle({ textDecorationLine: 'line-through' });
});

it('uses a deliberate code copy action instead of long-press text selection', () => {
  const copy = jest.spyOn(Clipboard, 'setString').mockImplementation(() => {});
  try {
    render(<Preview text={'可阅读的正文。\n\n```ts\nconst x = 1;\n```'} />);
    const prose = screen.getByText('可阅读的正文。');
    const code = screen.getByText('const x = 1;');
    expect(prose).not.toHaveProp('selectable', true);
    expect(code).not.toHaveProp('selectable', true);
    fireEvent(prose, 'longPress');
    fireEvent(code, 'longPress');
    expect(copy).not.toHaveBeenCalled();
    fireEvent.press(screen.getByRole('button', { name: '复制代码' }));
    expect(copy).toHaveBeenCalledWith('const x = 1;');
    expect(screen.getByRole('button', { name: '已复制' })).toBeOnTheScreen();
  } finally { copy.mockRestore(); }
});

it('handles the shared CJK emphasis rules, checklists and code fences', () => {
  render(<Preview text={'## 执行结果\n\n**已经完成。**然后继续\n\n- [x] 已验证\n- [ ] 待归档\n\n> 在下批执行。\n\n```ts\nconst completed = true;\n```'} />);
  expect(screen.getByRole('header', { name: '执行结果' })).toBeVisible();
  expect(screen.getByText('已经完成。')).toHaveStyle({ fontWeight: '700' });
  expect(screen.getByLabelText('已完成')).toHaveTextContent('✓');
  expect(screen.getByLabelText('待完成')).toHaveTextContent('□');
  expect(screen.getByText('已验证')).toBeVisible();
  expect(screen.getByText('在下批执行。')).toBeVisible();
  expect(within(screen.getByTestId('markdown-code')).getByText('const completed = true;')).toBeVisible();
});

it('dispatches Markdown image references to the caller and only opens explicit web links', () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const image = jest.fn((source: string, alt: string) => <Text>{`${alt} ${source}`}</Text>);
  try {
    render(<Preview renderImage={image} text={'[文档](https://example.com) 和 [宿主文件](file:///private/document.md)\n\n![本地缩略图][asset]\n\n[asset]: muster-mobile-image:0123 "已授权图片"'} />);
    expect(image).toHaveBeenCalledWith('muster-mobile-image:0123', '本地缩略图', '已授权图片');
    expect(screen.getByText('本地缩略图 muster-mobile-image:0123')).toBeVisible();
    const safe = screen.getByRole('link', { name: '文档' });
    expect(screen.queryByRole('link', { name: '宿主文件' })).toBeNull();
    expect(open).not.toHaveBeenCalled();
    fireEvent.press(safe);
    expect(open).toHaveBeenCalledWith('https://example.com');
  } finally { open.mockRestore(); }
});

it('renders flowchart and sequence fences with the desktop Mermaid grammar, native SVG and a source fallback', () => {
  render(<Preview text={'```mermaid\nflowchart LR\n  A[调度] --> B[页面]\n```\n\n```Mermaid\nsequenceDiagram\n  Phone->>Desktop: 已连接\n```\n\n```mermaid\nnot a supported declaration\n```'} />);
  expect(screen.getAllByLabelText('Mermaid 图表')).toHaveLength(2);
  const [flowchart, sequence] = screen.getAllByTestId('native-svg');
  expect(flowchart.props.accessibilityValue.text).toContain('调度');
  expect(sequence.props.accessibilityValue.text).toContain('已连接');
  expect(flowchart.props.accessibilityValue.text).not.toContain('var(');
  expect(within(screen.getByTestId('markdown-code')).getByText('not a supported declaration')).toBeVisible();
});

it('flattens the chosen palette and keeps diagram links from opening outside the chat', () => {
  let picture: ReturnType<typeof renderNativeMermaid>;
  function DarkPicture() {
    const { colors } = useMobileTheme();
    picture = renderNativeMermaid('flowchart LR\n  A[任务]\n  click A "https://example.com"', { ...colors, text: '#F4F6F4', page: '#151917' });
    return null;
  }
  render(<DarkPicture />);
  expect(picture?.xml).toContain('fill="#F4F6F4"');
  expect(picture?.xml).not.toContain('href=');
});

it('typesets an inline exponent and a display equation, and preserves prose currency', () => {
  render(<Preview text={'计算 $x^2$ 和价格 $5 和总价 $10 合计。\n\n$$\n\\frac{1}{2} + \\sqrt{3}\n$$'} />);
  const [inline, display] = screen.getAllByTestId('formula-svg');
  expect(inline.props.accessibilityValue.text).toContain('data-mml-node="msup"');
  expect(display.props.accessibilityValue.text).toContain('data-mml-node="mfrac"');
  expect(display.props.accessibilityValue.text).toContain('data-mml-node="msqrt"');
  expect(screen.getByText(/价格 \$5 和总价 \$10 合计/)).toBeVisible();
});
