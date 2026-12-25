import { CODEBUDDY_INTL } from "../config/codebuddy.js";
import { CodeBuddyChatExecutor } from "./codebuddy.js";

export class CodeBuddyIntlExecutor extends CodeBuddyChatExecutor {
  constructor() {
    super(CODEBUDDY_INTL);
  }
}

export default CodeBuddyIntlExecutor;
