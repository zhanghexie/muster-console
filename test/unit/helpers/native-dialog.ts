// jsdom lacks the top layer. The native focus and Escape behavior is also exercised in Chromium.
export function installNativeDialogMock(): void {
  const prototype = HTMLDialogElement.prototype;
  const originals = Object.getOwnPropertyDescriptors(prototype);
  beforeAll(() => Object.defineProperties(prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } }
  }));
  afterAll(() => {
    for (const key of ['showModal', 'close'] as const) {
      if (originals[key]) Object.defineProperty(prototype, key, originals[key]);
      else Reflect.deleteProperty(prototype, key);
    }
  });
}
