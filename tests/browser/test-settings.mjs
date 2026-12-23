// Synthetic, local-only test credentials. Never use these for an exposed server.
export const UI_TEST_PASSWORD = "kitsune-browser-test-only-password";
export const UI_TEST_HOST = "127.0.0.1";
export const UI_TEST_PORT = 20130;
export const UI_TEST_ORIGIN = `http://${UI_TEST_HOST}:${UI_TEST_PORT}`;
export const UI_BACKUP_TEST_PORT = 20131;
export const UI_BACKUP_TEST_ORIGIN = `http://${UI_TEST_HOST}:${UI_BACKUP_TEST_PORT}`;
