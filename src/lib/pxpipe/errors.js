// Only these diagnostics cross the management API and install-log boundary.
// Native loader, child and filesystem errors can contain credentials and paths.
const messages = {
  NOT_INSTALLED: "PXPIPE is not installed",
  NOT_RUNNING: "PXPIPE is not running",
  CHANGED: "PXPIPE changed during the operation. Recheck its status.",
  LOAD_FAILED: "Could not load the pinned PXPIPE module",
  CHECK_FAILED: "PXPIPE transform self-test failed",
  CHECK_TIMEOUT: "PXPIPE self-test timed out",
  SPAWN_FAILED: "Could not start Bun for PXPIPE installation",
  INSTALL_FAILED: "Bun could not install the pinned PXPIPE package",
  INSTALL_SIGNAL: "Bun installation was interrupted",
  INSTALL_TIMEOUT: "PXPIPE installation timed out after five minutes",
  INVALID_PACKAGE: "PXPIPE installation did not produce the pinned library",
  STORAGE_FAILED: "Could not prepare the private PXPIPE installation",
  STOP_FAILED: "Could not disable PXPIPE. Check the saved settings.",
  UNAVAILABLE: "PXPIPE is unavailable",
};

export function pxpipeError(code) {
  return Object.assign(new Error(messages[code]), { code });
}

export function publicFailure(error) {
  const code = typeof error?.code === "string" && Object.hasOwn(messages, error.code) ? error.code : "UNAVAILABLE";
  return { code, error: messages[code] };
}
