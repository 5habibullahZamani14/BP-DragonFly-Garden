export const isResizeObserverLoopWarning = (message: string) =>
  /\bResizeObserver loop (?:completed with undelivered notifications|limit exceeded)\b/i.test(message);
