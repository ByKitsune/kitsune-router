// Keep a synthetic activity stream open without a timer or a real connection.
// A finite route.fulfill SSE body is an EOF, which revokes live indicators.
export async function controlActivity(page, initial = null) {
  await page.addInitScript(snapshot => {
    const Native = window.EventSource;
    window.EventSource = class extends EventTarget {
      static CLOSED = 2;
      constructor(url, options) {
        super();
        const target = new URL(url, location.href);
        if (target.pathname !== "/api/usage/stream" || target.searchParams.get("mode") !== "activity") return new Native(url, options);
        window.usageSource = this;
        this.keyId = target.searchParams.get("keyId");
        this.readyState = 0;
        if (snapshot) queueMicrotask(() => {
          if (this.readyState === 2) return;
          this.open();
          this.send(snapshot);
        });
      }
      open() { this.readyState = 1; this.onopen?.(); }
      send(data) { this.onmessage?.({ data: JSON.stringify(data) }); }
      disconnect(state) { this.readyState = state; this.onerror?.(); }
      close() { this.readyState = 2; }
    };
  }, initial);
}
