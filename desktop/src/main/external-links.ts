export type WebContentsLike = {
  setWindowOpenHandler(handler: (details: { url: string }) => { action: "deny" }): void;
  on(event: "will-navigate", listener: (event: { preventDefault(): void }, url: string) => void): void;
  getURL(): string;
};

export function isExternalHttpUrl(url: string): boolean {
  return url.startsWith("http://") || url.startsWith("https://");
}

export function registerExternalLinkHandlers(
  contents: WebContentsLike,
  openExternal: (url: string) => void,
): void {
  contents.setWindowOpenHandler(({ url }) => {
    if (isExternalHttpUrl(url)) openExternal(url);
    return { action: "deny" as const };
  });
  contents.on("will-navigate", (event, url) => {
    if (!isExternalHttpUrl(url)) return;
    if (url === contents.getURL()) return;
    event.preventDefault();
    openExternal(url);
  });
}
