import chalk from "chalk";
import ora from "ora";
import open from "open";
import { startLocalServer, oauthFailure, OAuthInputError } from "./server.js";

/**
 * UI Helper Functions
 */

export function success(message) {
  console.log(chalk.green(`\n✓ ${message}\n`));
}

export function error(message) {
  console.log(chalk.red(`\n✗ ${message}\n`));
}

export function info(message) {
  console.log(chalk.blue(`\n${message}\n`));
}

export function warn(message) {
  console.log(chalk.yellow(`\n⚠ ${message}\n`));
}

export function gray(message) {
  console.log(chalk.gray(message));
}

export function spinner(text) {
  return ora(text);
}

// Start, match, and release the callback as a single CLI operation. In
// particular, URL construction and a failed browser launch own the same
// cleanup as success, denial and timeout.
export async function browserLogin(progress, { provider, state, buildAuthUrl, fixedPort, path = "/callback", host = "localhost" }) {
  const listener = await startLocalServer({ provider, state, fixedPort, path });
  try {
    const redirectUri = `http://${host}:${listener.port}${path}`;
    const authUrl = buildAuthUrl(redirectUri);
    progress.succeed(`Local server started on port ${listener.port}`);
    console.log(`If the browser doesn't open, visit:\n${authUrl}\n`);
    await open(authUrl);
    progress.start(`Waiting for ${provider} authorization...`);
    const callback = await listener.result;
    if (callback.error) throw new OAuthInputError(callback.error);
    return { ...callback, redirectUri };
  } finally {
    listener.close();
  }
}

export function loginFailure(progress, error) {
  const failure = oauthFailure(error);
  progress.fail(failure.message);
  return failure;
}

export function printSection(title) {
  console.log(chalk.blue(`\n${title}\n`));
}

export function printKeyValue(key, value, isSuccess = false) {
  const color = isSuccess ? chalk.green : chalk.gray;
  console.log(color(`  ${key}: ${value}`));
}

export function printList(items, isSuccess = false) {
  const symbol = isSuccess ? "✓" : "✗";
  const color = isSuccess ? chalk.green : chalk.gray;
  items.forEach((item) => {
    console.log(color(`  ${symbol} ${item}`));
  });
}

