// Make existing UI fixtures independent of the developer or CI machine locale.
jest.mock('../src/systemLocale', () => ({ systemLocale: jest.fn(() => 'zh-CN') }));
