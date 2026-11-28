export interface VSCodeApi {
  postMessage(message: unknown): void;
  getState<T = unknown>(): T | undefined;
  setState<T = unknown>(state: T): T;
}

declare global {
  interface Window {
    acquireVsCodeApi: () => VSCodeApi;
    __nemotronVSCodeApi?: VSCodeApi;
  }
}
